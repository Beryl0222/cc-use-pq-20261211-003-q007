import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { fields, id, list, order, positive, unique } from "../values.js";
import { readJson, restricted } from "../files.js";
import { Records, sha256, type Frame, type Position } from "./records.js";

type Source = { file: string; channel: string; office: string };
export type Stamp = { channel: string; office: string; size: number; digest: string };
export type InputFrame = Frame & { office: string };

async function catalog(path: string) {
  const input = fields(await readJson(path), ["files"], "record sources");
  const items: Source[] = list(input.files, 70, item => {
    const row = fields(item, ["file", "channel", "office"], "channel");
    if (typeof row.file !== "string" || row.file.length > 380 || row.file.includes("\0")) {
      throw new Error("invalid feed filename");
    }
    return { file: row.file, channel: id(row.channel, "channel"), office: id(row.office, "office") };
  });
  unique(items, row => row.channel, "channel");
  return { items: items.sort((a, b) => order(a.channel, b.channel)), base: await realpath(dirname(path)) };
}

const maxBytes = 6 * 1024 * 1024;

async function decode(file: string, input: Source, width: number) {
  const reader = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await reader.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(maxBytes)) {
      throw new Error("data channel exceeds maximum input bytes");
    }
    const frames: InputFrame[] = [];
    const hash = createHash("sha256");
    const records = new Records(input.channel, item => {
      if (frames.length >= 12_000) {
        throw new Error("too many entries in one input channel");
      }
      frames.push({ ...item, office: input.office });
    });
    const block = Buffer.alloc(width);
    let start = 0;
    while (start < Number(before.size)) {
      const read = await reader.read(block, 0, Math.min(block.length, Number(before.size) - start), start);
      if (read.bytesRead === 0) {
        throw new Error("truncated channel file");
      }
      const frame = block.subarray(0, read.bytesRead);
      start += frame.length;
      hash.update(frame);
      records.push(frame);
    }
    records.finish();
    const after = await reader.stat({ bigint: true });
    if (after.size !== before.size || after.ctimeNs !== before.ctimeNs || after.mtimeNs !== before.mtimeNs) {
      throw new Error("channel changed during review");
    }
    return { frames, stamp: { channel: input.channel, office: input.office, size: start, digest: hash.digest("hex") } };
  } finally {
    await reader.close();
  }
}

export async function ingest(file: string, width: number) {
  positive(width, "read width", 65_536);
  const { items, base } = await catalog(file);
  const frames: InputFrame[] = [];
  const sources: Stamp[] = [];
  const files = new Set<string>();
  for (const input of items) {
    const file = await restricted(base, input.file);
    if (files.has(file)) {
      throw new Error("physical input referenced more than once");
    }
    files.add(file);
    const decoded = await decode(file, input, width);
    sources.push(decoded.stamp);
    frames.push(...decoded.frames);
    if (frames.length > 50_000) {
      throw new Error("too many records in one review");
    }
  }
  return { frames, sources };
}

export async function original(file: string, source: Stamp, span: Position) {
  if (span.channel !== source.channel || !Number.isSafeInteger(span.from) ||
      !Number.isSafeInteger(span.to) || span.from < 0 || span.to <= span.from || span.to > source.size) {
    throw new Error("invalid range in archived input");
  }
  const { items, base } = await catalog(file);
  const input = items.find(item => item.channel === source.channel && item.office === source.office);
  if (!input) {
    throw new Error("archived channel not present in source listing");
  }
  const handle = await open(await restricted(base, input.file), constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== source.size || stat.size > maxBytes) {
      throw new Error("source does not match the archived channel");
    }
    const bytes = await handle.readFile();
    if (bytes.length !== source.size || sha256(bytes) !== source.digest) {
      throw new Error("source does not match the archived channel");
    }
    return bytes.subarray(span.from, span.to).toString("base64");
  } finally {
    await handle.close();
  }
}
