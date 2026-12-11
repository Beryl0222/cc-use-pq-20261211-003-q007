import { basename, dirname, isAbsolute } from "node:path";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { fields, id, list, order, unique } from "../values.js";
import { readJson, restricted } from "../files.js";
import { fingerprint, writeOnce } from "./archive.js";
import { readPress } from "./press.js";

async function fromFile(base: string, websitePath: string, expected: number) {
  const file = await open(await restricted(base, websitePath), constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stamp = await file.stat();
    if (!stamp.isFile() || stamp.size !== expected) {
      return { size: stamp.size, matches: false, code: "size" };
    }
    const data = await file.readFile();
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    return { size: data.length, matches: data.length === expected, code: "digest", hash: fingerprint(text) };
  } finally {
    await file.close();
  }
}

export async function physical(print: string, file: string) {
  const [archive, raw] = await Promise.all([readPress(print), readJson(file)]);
  const form = fields(raw, ["format", "press", "proofs"], "physical page manifest");
  if (form.format !== "foldout-physical/1" || form.press !== archive.digest) {
    throw new Error("manifest names a different press packet");
  }
  const pages = new Map(archive.pack.pages.map(row => [row.page, row]));
  const attachments = list(form.proofs, 1500, item => {
    const row = fields(item, ["page", "path"], "page delivery");
    if (typeof row.path !== "string" || row.path.length > 300 || row.path.includes("\0") ||
        isAbsolute(row.path) || basename(row.path) === ".") {
      throw new Error("invalid delivered page filename");
    }
    return { page: id(row.page, "page"), path: row.path };
  });
  unique(attachments, item => item.page, "delivered page");
  const base = await realpath(dirname(file));
  const received = [];
  const seen = new Set<string>();
  for (const item of attachments.sort((a, b) => order(a.page, b.page))) {
    const page = pages.get(item.page);
    if (!page) {
      received.push({ page: item.page, state: "unscheduled" });
    } else {
      const copy = await fromFile(base, item.path, page.bytes);
      received.push({ page: item.page, size: copy.size,
        state: copy.matches && copy.hash === page.hash ? "verified" : copy.code });
      seen.add(item.page);
    }
  }
  const missing = [...pages.keys()].filter(page => !seen.has(page)).sort(order);
  return { format: "foldout-physical-audit/1", press: archive.digest, inventory: fingerprint(raw), received, missing };
}

export async function issuePhysical(print: string, file: string, out: string) {
  const review = await physical(print, file);
  const bundle = { checksum: fingerprint(review), review };
  await writeOnce(out, bundle);
  return bundle;
}
