import { randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readJson } from "../files.js";
import { canonical, fields, natural, sha } from "../values.js";
import { ingest, original } from "../ingest/index.js";
import { sha256 } from "../ingest/records.js";
import { edits } from "../editor/edits.js";
import { guide } from "../editor/route-book.js";
import { walks } from "../walk/itinerary.js";

export interface Inputs {
  guide: string;
  feeds: string;
  width: number;
}
export const fingerprint = (value: unknown) => sha256(canonical(value));

export async function preview(input: Inputs, at: number) {
  natural(at, "editorial cutoff");
  const [defaults, pulled] = await Promise.all([readJson(input.guide), ingest(input.feeds, input.width)]);
  const rules = guide(defaults);
  const desk = edits(pulled.frames, rules, at);
  return { format: "foldout-review/1", edition: rules.edition, cutoff: at,
    guide: fingerprint(defaults), sources: pulled.sources, routes: walks(rules, desk), flagged: desk.flagged };
}
type Report = Awaited<ReturnType<typeof preview>>;

export async function writeOnce(path: string, data: unknown) {
  const temp = join(dirname(path), "." + basename(path) + "." + randomUUID());
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(data, null, 2) + "\n");
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temp, path);
  } finally {
    await unlink(temp);
  }
}

export async function issue(inputs: Inputs, at: number, file: string) {
  const report = await preview(inputs, at);
  const envelope = { report, checksum: fingerprint(report) };
  await writeOnce(file, envelope);
  return envelope;
}

export async function readIssue(file: string) {
  const raw = fields(await readJson(file), ["report", "checksum"], "foldout envelope");
  const value = fields(raw.report, ["format", "edition", "cutoff", "guide", "sources", "routes", "flagged"], "foldout archive");
  const checksum = sha(raw.checksum, "foldout digest");
  if (value.format !== "foldout-review/1" || fingerprint(value) !== checksum ||
      !Array.isArray(value.routes) || !Array.isArray(value.sources)) {
    throw new Error("foldout archive checksum or layout does not match");
  }
  natural(value.cutoff, "archived cutoff");
  return { checksum, report: value as unknown as Report };
}

export async function verify(input: Inputs, file: string) {
  const chosen = await readIssue(file);
  const current = await preview(input, chosen.report.cutoff);
  if (fingerprint(current) !== chosen.checksum) {
    throw new Error("supplied evidence does not reproduce the foldout");
  }
  return { verified: true, checksum: chosen.checksum };
}

export async function evidence(file: string, feeds: string, route: string, stop: string) {
  const { report } = await readIssue(file);
  const text = report.routes.find(item => item.route === route)?.ribbon.find(item => item.stop === stop);
  if (!text) {
    throw new Error("route does not have a visible paragraph at that stop");
  }
  const stamp = report.sources.find(row => row.channel === text.source.channel);
  if (!stamp) {
    throw new Error("paragraph has no archived channel proof");
  }
  return { text, original: await original(feeds, stamp, text.source) };
}
