import { fields, id, list, natural, order, positive, unique } from "../values.js";
import { readJson } from "../files.js";
import { compare } from "./compare.js";
import { fingerprint, readIssue, writeOnce } from "./archive.js";

interface Location {
  location: string;
  route: string;
  quantity: number;
  edition: string;
  firstReceived: number;
}
function location(raw: unknown): Location {
  const row = fields(raw, ["location", "route", "quantity", "edition", "firstReceived"], "receipt inventory");
  return { location: id(row.location, "location"), route: id(row.route, "route"),
    quantity: positive(row.quantity, "printed copies", 100000), edition: id(row.edition, "marked edition"),
    firstReceived: natural(row.firstReceived, "received minute") };
}
export async function reprint(before: string, after: string, inventory: string) {
  const [diff, prior, current, raw] = await Promise.all([
    compare(before, after), readIssue(before), readIssue(after), readJson(inventory),
  ]);
  const body = fields(raw, ["format", "old", "locations", "runLimit"], "inventory review");
  if (body.format !== "foldout-printed-inventory/1" || body.old !== prior.checksum) {
    throw new Error("inventory does not match old print");
  }
  let remaining = natural(body.runLimit, "reprint copy limit", 1_000_000);
  const lists = list(body.locations, 8000, location).sort((a, b) =>
    a.firstReceived - b.firstReceived || order(a.location, b.location) || order(a.route, b.route));
  unique(lists, row => row.location + "/" + row.route, "location and route");
  const affected = new Map(diff.details.map(row => [row.route, row]));
  const records = [];
  for (const row of lists) {
    const changed = affected.get(row.route);
    let status: string;
    let replacement = 0;
    if (row.edition !== prior.report.edition || row.firstReceived > current.report.cutoff) {
      status = "unknown_inventory";
    } else if (!changed) {
      status = "unknown_route";
    } else if (!changed.needsReprint) {
      status = "unchanged";
    } else if (changed.status !== "available") {
      status = "hold_for_material";
    } else if (row.quantity > remaining) {
      status = "capacity";
    } else {
      status = "replace";
      replacement = row.quantity;
      remaining -= replacement;
    }
    records.push({ location: row.location, route: row.route, previousCopies: row.quantity, replacement, status });
  }
  return { format: "foldout-reprint/1", before: prior.checksum, after: current.checksum,
    stock: fingerprint(raw), remaining, records };
}

export async function issueReprint(before: string, after: string, inventory: string, output: string) {
  const queue = await reprint(before, after, inventory);
  const packed = { checksum: fingerprint(queue), queue };
  await writeOnce(output, packed);
  return packed;
}

export async function verifyReprint(before: string, after: string, inventory: string, output: string) {
  const saved = fields(await readJson(output), ["checksum", "queue"], "reprint issue");
  if (fingerprint(saved.queue) !== saved.checksum || fingerprint(await reprint(before, after, inventory)) !== saved.checksum) {
    throw new Error("reprint decision differs from archived stock");
  }
  return { verified: true, checksum: saved.checksum };
}
