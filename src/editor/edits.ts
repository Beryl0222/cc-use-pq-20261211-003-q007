import { canonical, fields, id, interval, natural, order, positive, sha, type Interval } from "../values.js";
import type { InputFrame } from "../ingest/index.js";
import type { Position } from "../ingest/records.js";
import type { Guide } from "./route-book.js";

type Document = {
  type: "prose";
  stop: string;
  language: string;
  revision: number;
  text: string;
  primary?: string;
};
type Closure = {
  type: "closure";
  stop: string;
  notice: string;
  window: Interval;
};
export type Edit = (Document | Closure) & { received: number; span: Position; digest: string; office: string };

function read(value: unknown, frame: Extract<InputFrame, { value: unknown }>): Edit {
  if (!value || typeof value !== "object" || !("type" in value)) {
    throw new Error("record has no editorial type");
  }
  const base = { span: frame.span, digest: frame.digest, office: frame.office };
  if (value.type === "prose") {
    const row = fields(value, ["type", "stop", "language", "revision", "text", "primary", "received"], "prose");
    if (typeof row.text !== "string" || Buffer.byteLength(row.text) > 4500 || !row.text.trim()) {
      throw new Error("invalid copy text");
    }
    const language = id(row.language, "language");
    const primary = row.primary === undefined ? undefined : sha(row.primary, "source copy digest");
    if ((language === "base") === Boolean(primary)) {
      throw new Error("translations must reference one source version");
    }
    return { ...base, type: "prose", language, stop: id(row.stop, "stop"),
      revision: positive(row.revision, "revision"), text: row.text, received: natural(row.received, "receipt"),
      ...(primary ? { primary } : {}) };
  }
  if (value.type === "closure") {
    const row = fields(value, ["type", "stop", "notice", "from", "to", "received"], "closure");
    return { ...base, type: "closure", stop: id(row.stop, "closed stop"), notice: id(row.notice, "notice"),
      window: interval(row.from, row.to, "closure"), received: natural(row.received, "receipt") };
  }
  throw new Error("unsupported editorial type");
}

type Prose = Extract<Edit, { type: "prose" }>;
type Notice = Extract<Edit, { type: "closure" }>;
export interface EditorialFile {
  byStop: Map<string, Map<string, Prose[]>>;
  closures: Map<string, Notice[]>;
  flagged: Array<{ span: Position; reason: string }>;
}

function sortEdits(a: Edit, b: Edit) {
  return a.received - b.received || order(a.span.channel, b.span.channel) || a.span.from - b.span.from;
}

export function edits(frames: InputFrame[], config: Guide, cutoff: number): EditorialFile {
  const flagged: EditorialFile["flagged"] = [];
  const byStop: EditorialFile["byStop"] = new Map();
  const groups = new Map<string, Notice[]>();
  for (const frame of frames) {
    if ("reason" in frame) {
      flagged.push({ span: frame.span, reason: "frame:" + frame.reason });
      continue;
    }
    try {
      const item = read(frame.value, frame);
      if (item.received > cutoff) {
        continue;
      }
      if (item.office !== config.stops.get(item.stop)?.office) {
        flagged.push({ span: frame.span, reason: "wrong_office_or_stop" });
        continue;
      }
      if (item.type === "prose") {
        const byLanguage = byStop.get(item.stop) ?? new Map<string, Prose[]>();
        const copies = byLanguage.get(item.language) ?? [];
        copies.push(item);
        byLanguage.set(item.language, copies);
        byStop.set(item.stop, byLanguage);
      } else {
        const key = item.stop + "/" + item.notice;
        const notices = groups.get(key) ?? [];
        notices.push(item);
        groups.set(key, notices);
      }
    } catch (error) {
      flagged.push({ span: frame.span, reason: error instanceof Error ? error.message : "invalid source" });
    }
  }

  const closures: EditorialFile["closures"] = new Map();
  for (const proposals of groups.values()) {
    proposals.sort(sortEdits);
    const item = proposals[0];
    if (proposals.some(proposal => canonical(proposal.window) !== canonical(item.window))) {
      for (const row of proposals) {
        flagged.push({ span: row.span, reason: "contradictory_notice" });
      }
    }
    // A contested notice keeps the union conservatively closed.
    const existing = closures.get(item.stop) ?? [];
    existing.push(...proposals);
    closures.set(item.stop, existing);
  }
  flagged.sort((a, b) => order(a.span.channel, b.span.channel) || a.span.from - b.span.from);
  return { byStop, closures, flagged };
}

function latest(all: Prose[] | undefined) {
  if (!all?.length) {
    return { state: "missing" as const };
  }
  const revision = all.reduce((max, value) => Math.max(max, value.revision), 0);
  const visible = all.filter(item => item.revision === revision).sort(sortEdits);
  if (visible.some(row => row.text !== visible[0].text || row.primary !== visible[0].primary)) {
    return { state: "contested" as const, revision };
  }
  return { state: "ready" as const, entry: visible[0] };
}

export function copyFor(file: EditorialFile, stop: string, language: string) {
  const possible = file.byStop.get(stop);
  const base = latest(possible?.get("base"));
  if (base.state !== "ready" || language === "base") {
    return base;
  }
  const translated = latest(possible?.get(language)?.filter(row => row.primary === base.entry.digest));
  if (translated.state === "missing" && possible?.get(language)?.length) {
    return { state: "old_base" as const, revision: base.entry.revision };
  }
  return translated;
}
