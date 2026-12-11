import { fields, id, interval, list, natural, order, unique, type Interval } from "../values.js";
import { readJson } from "../files.js";
import { fingerprint, readIssue, writeOnce } from "./archive.js";

type Review = Awaited<ReturnType<typeof readIssue>>;
type Route = Review["report"]["routes"][number];
export interface Card {
  kiosk: string;
  route: string;
  language: string;
  date: Interval;
  guide: string;
  expires: number;
  starts: number;
  lastStop: number;
  stops: Array<{ stop: string; starts: number; ends: number }>;
}
type Pending = { kiosk: string; route: string; reason: "unknown_route" | "unavailable_route" | "language" | "window" | "requested_twice" };

function request(value: unknown) {
  const row = fields(value, ["kiosk", "routes", "hours", "languages"], "kiosk configuration");
  const languages = list(row.languages, 80, part => id(part, "supported language"));
  unique(languages, language => language, "language");
  const hours = fields(row.hours, ["from", "to"], "desk hours");
  return { kiosk: id(row.kiosk, "kiosk"), routes: list(row.routes, 500, part => id(part, "route")),
    date: interval(hours.from, hours.to, "desk hours"), languages: new Set(languages) };
}

function lastCollection(route: Route, hours: Interval, cutoff: number) {
  const first = route.ribbon[0].visit.from;
  const start = Math.max(hours.from, cutoff);
  const end = Math.min(hours.to, first + 1);
  if (start >= end) {
    return null;
  }
  return { from: start, to: end };
}

export async function kioskCards(report: string, requested: string) {
  const [review, input] = await Promise.all([readIssue(report), readJson(requested)]);
  const row = fields(input, ["format", "report", "kiosks"], "pickup request");
  if (row.format !== "foldout-pickup/1" || row.report !== review.checksum) {
    throw new Error("pickup requires the referenced foldout");
  }
  const labels = list(row.kiosks, 150, request).sort((a, b) => order(a.kiosk, b.kiosk));
  unique(labels, entry => entry.kiosk, "kiosk");
  const routes = new Map(review.report.routes.map(row => [row.route, row]));
  const cards: Card[] = [];
  const pending: Pending[] = [];
  for (const label of labels) {
    const once = new Set<string>();
    for (const routeId of label.routes) {
      const route = routes.get(routeId);
      const entry = { kiosk: label.kiosk, route: routeId };
      if (once.has(routeId)) {
        pending.push({ ...entry, reason: "requested_twice" });
      } else if (!route) {
        pending.push({ ...entry, reason: "unknown_route" });
      } else if (route.state !== "available" || route.ribbon.length === 0) {
        pending.push({ ...entry, reason: "unavailable_route" });
      } else if (!label.languages.has(route.language)) {
        pending.push({ ...entry, reason: "language" });
      } else {
        const window = lastCollection(route, label.date, review.report.cutoff);
        if (!window) {
          pending.push({ ...entry, reason: "window" });
        } else {
          cards.push({ ...entry, language: route.language, date: window, guide: review.checksum,
            expires: window.to, starts: route.ribbon[0].visit.from, lastStop: route.ribbon.at(-1)!.visit.to,
            stops: route.ribbon.map(item => ({ stop: item.stop, starts: item.visit.from, ends: item.visit.to })) });
        }
      }
      once.add(routeId);
    }
  }
  return { format: "foldout-kiosk/1", guide: review.checksum, request: fingerprint(input), cards, pending };
}

export async function issueKiosk(report: string, requested: string, output: string) {
  const record = await kioskCards(report, requested);
  const envelope = { checksum: fingerprint(record), record };
  await writeOnce(output, envelope);
  return envelope;
}

export async function verifyKiosk(report: string, requested: string, archive: string) {
  const stored = fields(await readJson(archive), ["checksum", "record"], "kiosk issue");
  if (fingerprint(stored.record) !== stored.checksum ||
      fingerprint(await kioskCards(report, requested)) !== stored.checksum) {
    throw new Error("pickup materials do not reproduce that issue");
  }
  return { verified: true, checksum: stored.checksum };
}

export async function lookup(archive: string, kiosk: string, route: string, at: number) {
  const document = fields(await readJson(archive), ["checksum", "record"], "kiosk archive");
  const body = fields(document.record, ["format", "guide", "request", "cards", "pending"], "archived kiosk cards");
  if (body.format !== "foldout-kiosk/1" || fingerprint(body) !== document.checksum) {
    throw new Error("invalid kiosk archive");
  }
  natural(at, "collection minute");
  const cards = list(body.cards, 75000, value => value as Card);
  const approved = cards.find(row => row.kiosk === kiosk && row.route === route);
  if (!approved) {
    return { state: "not_issued", kiosk, route };
  }
  if (at < approved.date.from || at >= approved.date.to) {
    return { state: "outside_pickup", kiosk, route, date: approved.date };
  }
  return { state: "available", card: approved };
}
