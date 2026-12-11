import { order } from "../values.js";
import { next, subtract, type Booking } from "./calendar.js";
import { connection, type Guide, type Route } from "../editor/route-book.js";
import { copyFor, type EditorialFile } from "../editor/edits.js";
import type { Position } from "../ingest/records.js";

interface PrintedStop {
  stop: string;
  text: string;
  edition: number;
  digest: string;
  source: Position;
  visit: Booking;
  walk?: Booking;
}
interface Issue {
  stop: string;
  reason: "missing" | "contested" | "old_base" | "disconnected" | "closed_link" | "closed_stop";
  blocker?: Position;
}
export interface Itinerary {
  route: string;
  language: string;
  requested: { from: number; to: number };
  state: "available" | "needs_material";
  ribbon: PrintedStop[];
  issues: Issue[];
}

function itinerary(route: Route, settings: Guide, file: EditorialFile): Itinerary {
  const ribbon: PrintedStop[] = [];
  const issues: Issue[] = [];
  let arrival = route.first;
  let preceding: string | undefined;
  let interrupted = false;
  for (const key of route.stops) {
    const stop = settings.stops.get(key)!;
    const source = copyFor(file, key, route.language);
    if (source.state !== "ready") {
      issues.push({ stop: key, reason: source.state });
    }
    if (interrupted) {
      continue;
    }
    let walk: Booking | undefined;
    if (preceding) {
      const edge = settings.links.get(connection(preceding, key));
      if (!edge) {
        issues.push({ stop: key, reason: "disconnected" });
        interrupted = true;
        continue;
      }
      walk = next(edge.windows, arrival, route.latest, edge.minutes);
      if (!walk) {
        issues.push({ stop: key, reason: "closed_link" });
        interrupted = true;
        continue;
      }
      arrival = walk.to;
    }
    const closure = file.closures.get(key) ?? [];
    const slots = subtract(stop.windows, closure.map(item => item.window));
    const visit = next(slots, arrival, route.latest, stop.minutes);
    if (!visit) {
      const notice = closure.find(item => item.window.from < route.latest && item.window.to > arrival);
      issues.push({ stop: key, reason: "closed_stop", ...(notice ? { blocker: notice.span } : {}) });
      interrupted = true;
      continue;
    }
    if (source.state === "ready") {
      const row = source.entry;
      ribbon.push({ stop: key, text: row.text, edition: row.revision, digest: row.digest, source: row.span,
        visit, ...(walk ? { walk } : {}) });
    }
    arrival = visit.to;
    preceding = key;
  }
  return { route: route.route, language: route.language, requested: { from: route.first, to: route.latest },
    state: issues.length > 0 ? "needs_material" : "available", ribbon, issues };
}

export function walks(settings: Guide, file: EditorialFile) {
  return settings.routes.slice().sort((a, b) => order(a.route, b.route)).map(row => itinerary(row, settings, file));
}
