import { order } from "../values.js";
import { fingerprint, readIssue } from "./archive.js";

type Issue = Awaited<ReturnType<typeof readIssue>>;
type Route = Issue["report"]["routes"][number];
type PrintedStop = Route["ribbon"][number];

function byStop(stop?: PrintedStop) {
  if (!stop) {
    return null;
  }
  return { digest: stop.digest, visit: stop.visit, walk: stop.walk ?? null, origin: stop.source };
}

function changedStops(initial?: Route, current?: Route) {
  const before = new Map(initial?.ribbon.map(row => [row.stop, row]));
  const after = new Map(current?.ribbon.map(row => [row.stop, row]));
  return [...new Set([...before.keys(), ...after.keys()])].sort(order).flatMap(stop => {
    const a = byStop(before.get(stop));
    const b = byStop(after.get(stop));
    if (fingerprint(a) === fingerprint(b)) {
      return [];
    }
    let reason: "added" | "removed" | "content" | "schedule" | "source";
    if (!a) {
      reason = "added";
    } else if (!b) {
      reason = "removed";
    } else if (a.digest !== b.digest) {
      reason = "content";
    } else if (fingerprint([a.visit, a.walk]) !== fingerprint([b.visit, b.walk])) {
      reason = "schedule";
    } else {
      reason = "source";
    }
    return [{ stop, reason, before: a, after: b }];
  });
}

export async function compare(before: string, after: string) {
  const [a, b] = await Promise.all([readIssue(before), readIssue(after)]);
  if (b.report.cutoff < a.report.cutoff) {
    throw new Error("second publication predates the first");
  }
  const old = new Map(a.report.routes.map(row => [row.route, row]));
  const next = new Map(b.report.routes.map(row => [row.route, row]));
  const details = [...new Set([...old.keys(), ...next.keys()])].sort(order).map(route => {
    const initial = old.get(route);
    const current = next.get(route);
    const previous = initial?.state ?? "absent";
    const status = current?.state ?? "absent";
    const issues = current?.issues ?? [];
    return { route, previous, status, changes: changedStops(initial, current), issues,
      needsReprint: previous !== status || fingerprint(initial?.ribbon ?? []) !== fingerprint(current?.ribbon ?? []) };
  });
  return { initial: a.checksum, current: b.checksum, editionChanged: a.report.edition !== b.report.edition, details };
}
