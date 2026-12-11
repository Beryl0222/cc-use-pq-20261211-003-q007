import { byTime, fields, id, interval, list, positive, unique, type Interval } from "../values.js";

export interface Stop {
  stop: string;
  office: string;
  minutes: number;
  windows: Interval[];
}
export interface Connection {
  from: string;
  to: string;
  minutes: number;
  windows: Interval[];
}
export interface Route {
  route: string;
  stops: string[];
  first: number;
  latest: number;
  language: string;
}
export interface Guide {
  edition: string;
  stops: Map<string, Stop>;
  links: Map<string, Connection>;
  routes: Route[];
}

function availability(value: unknown) {
  const rows = list(value, 400, item => {
    const raw = fields(item, ["from", "to"], "availability");
    return interval(raw.from, raw.to, "open interval");
  }).sort(byTime);
  if (rows.some((row, index) => index > 0 && rows[index - 1].to > row.from)) {
    throw new Error("overlapping scheduled opening");
  }
  return rows;
}

function stop(item: unknown): Stop {
  const row = fields(item, ["stop", "office", "minutes", "windows"], "stop");
  return { stop: id(row.stop, "stop"), office: id(row.office, "office"),
    minutes: positive(row.minutes, "visit minutes", 1440), windows: availability(row.windows) };
}

function link(item: unknown): Connection {
  const row = fields(item, ["from", "to", "minutes", "windows"], "connection");
  return { from: id(row.from, "departure stop"), to: id(row.to, "arrival stop"),
    minutes: positive(row.minutes, "walk minutes", 1440), windows: availability(row.windows) };
}

export function connection(from: string, to: string) {
  return from + "/" + to;
}

function route(item: unknown): Route {
  const row = fields(item, ["route", "stops", "first", "latest", "language"], "route");
  const window = interval(row.first, row.latest, "route window");
  const stops = list(row.stops, 60, key => id(key, "planned stop"));
  if (!stops.length || new Set(stops).size !== stops.length) {
    throw new Error("route must contain distinct stops");
  }
  return { route: id(row.route, "route"), stops, first: window.from, latest: window.to,
    language: id(row.language, "printed language") };
}

export function guide(raw: unknown): Guide {
  const row = fields(raw, ["format", "edition", "stops", "links", "routes"], "guide defaults");
  if (row.format !== "foldout/1") {
    throw new Error("unknown foldout edition");
  }
  const stops = unique(list(row.stops, 1200, stop), row => row.stop, "stop");
  const links = unique(list(row.links, 4000, link), row => connection(row.from, row.to), "directional connection");
  const routes = list(row.routes, 500, route);
  unique(routes, row => row.route, "route");
  for (const row of links.values()) {
    if (row.from === row.to || !stops.has(row.from) || !stops.has(row.to)) {
      throw new Error("connection references unknown or identical stops");
    }
  }
  for (const route of routes) {
    if (route.stops.some(key => !stops.has(key))) {
      throw new Error("route references unknown stop");
    }
  }
  return { edition: id(row.edition, "edition"), stops, links, routes };
}
