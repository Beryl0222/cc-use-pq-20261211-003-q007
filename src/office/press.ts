import { canonical, fields, id, list, natural, order, positive, sha, unique } from "../values.js";
import { readJson } from "../files.js";
import { fingerprint, readIssue, writeOnce } from "./archive.js";

type Archive = Awaited<ReturnType<typeof readIssue>>;
type Itinerary = Archive["report"]["routes"][number];
interface Page {
  page: string;
  route: string;
  first: number;
  last: number;
  language: string;
  headings: boolean;
}
interface Pending {
  page: string;
  route: string;
  reason: "no_route" | "needs_material" | "wrong_language" | "outside_route" | "excess_bytes";
}

function page(value: unknown): Page {
  const raw = fields(value, ["page", "route", "first", "last", "language", "headings"], "page order");
  const first = natural(raw.first, "first stop position", 80);
  const last = positive(raw.last, "end position", 80);
  if (last <= first || typeof raw.headings !== "boolean") {
    throw new Error("invalid page bounds or headings");
  }
  return { page: id(raw.page, "page"), route: id(raw.route, "route"), first, last,
    language: id(raw.language, "language"), headings: raw.headings };
}

function parse(value: unknown) {
  const data = fields(value, ["format", "review", "pages", "bound"], "press order");
  if (data.format !== "foldout-press-order/1") {
    throw new Error("unknown press order");
  }
  const pages = list(data.pages, 1000, page);
  unique(pages, row => row.page, "page");
  return { review: sha(data.review, "required report"), pages, bound: positive(data.bound, "press bytes", 2_000_000) };
}

function selected(page: Page, itinerary: Itinerary | undefined) {
  if (!itinerary) {
    return { reason: "no_route" as const };
  }
  if (itinerary.state !== "available") {
    return { reason: "needs_material" as const };
  }
  if (itinerary.language !== page.language) {
    return { reason: "wrong_language" as const };
  }
  if (page.last > itinerary.ribbon.length) {
    return { reason: "outside_route" as const };
  }
  const stops = itinerary.ribbon.slice(page.first, page.last);
  const lines = stops.map(row => page.headings ? row.stop + "\n" + row.text : row.text);
  const displayed = lines.join("\n\n") + "\n";
  return { displayed, bytes: Buffer.byteLength(displayed), hash: fingerprint(displayed),
    paragraphs: stops.map(row => ({ stop: row.stop, revision: row.edition, source: row.source, digest: row.digest })) };
}

export async function press(report: string, orderFile: string) {
  const [approved, form] = await Promise.all([readIssue(report), readJson(orderFile)]);
  const orderForm = parse(form);
  if (orderForm.review !== approved.checksum) {
    throw new Error("press order refers to a different approved foldout");
  }
  const routes = new Map(approved.report.routes.map(row => [row.route, row]));
  const pages = [];
  const held: Pending[] = [];
  let bytes = 0;
  for (const page of orderForm.pages) {
    const pick = selected(page, routes.get(page.route));
    if (pick.reason) {
      held.push({ page: page.page, route: page.route, reason: pick.reason });
    } else if (pick.bytes + bytes > orderForm.bound) {
      held.push({ page: page.page, route: page.route, reason: "excess_bytes" });
    } else {
      bytes += pick.bytes;
      pages.push({ page: page.page, route: page.route, language: page.language,
        shown: pick.displayed, bytes: pick.bytes, hash: pick.hash, paragraphs: pick.paragraphs });
    }
  }
  return { format: "foldout-press/1", review: approved.checksum, order: fingerprint(form),
    bound: orderForm.bound, bytes, pages, held };
}

export async function issuePress(report: string, orderFile: string, path: string) {
  const pack = await press(report, orderFile);
  const envelope = { pack, digest: fingerprint(pack) };
  await writeOnce(path, envelope);
  return envelope;
}

export async function readPress(path: string) {
  const raw = fields(await readJson(path), ["pack", "digest"], "press proof");
  const pack = fields(raw.pack, ["format", "review", "order", "bound", "bytes", "pages", "held"], "printed dossier");
  const digest = sha(raw.digest, "press digest");
  if (pack.format !== "foldout-press/1" || fingerprint(pack) !== digest || !Array.isArray(pack.pages)) {
    throw new Error("incorrect press proof");
  }
  return { digest, pack: pack as unknown as Awaited<ReturnType<typeof press>> };
}

export async function verifyPress(report: string, orderFile: string, path: string) {
  const archive = await readPress(path);
  if (canonical(archive.pack) !== canonical(await press(report, orderFile))) {
    throw new Error("supplied materials do not reproduce the press pack");
  }
  return { verified: true, digest: archive.digest };
}
