import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { framed, sha256 } from "../src/ingest/records.js";

export function prose(stop: string, language: string, revision: number, text: string, received: number, primary?: string) {
  return { type: "prose", stop, language, revision, text, received, ...(primary ? { primary } : {}) };
}
export const digest = (row: unknown) => sha256(JSON.stringify(row));

export function drafts() {
  const bridge = prose("Bridge", "base", 1, "百年石桥𠀀；请看第一块踏石。", 5);
  const mill = prose("Mill", "base", 1, "磨坊的第一个水轮。", 6);
  const barn = prose("Barn", "base", 1, "农具说明：\n一柜蓝布。", 5);
  return {
    bridge, mill, barn,
    bridgeTranslation: prose("Bridge", "en", 1, 'Stone bridge, say "hello".', 10, digest(bridge)),
    millTranslation: prose("Mill", "en", 1, "First waterwheel, old mill.", 11, digest(mill)),
  };
}

export function guide() {
  return {
    format: "foldout/1", edition: "FirstPrint",
    stops: [
      { stop: "Bridge", office: "River", minutes: 10, windows: [{ from: 25, to: 70 }] },
      { stop: "Mill", office: "River", minutes: 15, windows: [{ from: 30, to: 100 }] },
      { stop: "Barn", office: "Farm", minutes: 10, windows: [{ from: 40, to: 82 }] },
    ],
    links: [{ from: "Bridge", to: "Mill", minutes: 6, windows: [{ from: 28, to: 92 }] }],
    routes: [
      { route: "English", language: "en", first: 25, latest: 78, stops: ["Bridge", "Mill"] },
      { route: "FarmOnly", language: "base", first: 45, latest: 67, stops: ["Barn"] },
      { route: "RiverWalk", language: "base", first: 25, latest: 78, stops: ["Bridge", "Mill"] },
    ],
  };
}

export async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "foldout-proof-"));
  const path = (name: string) => join(root, name);
  const json = (name: string, data: unknown) => writeFile(path(name), JSON.stringify(data));
  const raw = (name: string, frames: unknown[]) => writeFile(path(name), Buffer.concat(frames.map(framed)));
  const copy = drafts();
  const river = [copy.bridge, copy.mill, copy.bridgeTranslation, copy.millTranslation];
  await raw("river.wire", river);
  await raw("farm.wire", [copy.barn]);
  await json("guide.json", guide());
  await json("feeds.json", { files: [{ channel: "RiverWire", office: "River", file: "river.wire" },
    { channel: "FarmWire", office: "Farm", file: "farm.wire" }] });
  const inputs = { guide: path("guide.json"), feeds: path("feeds.json"), width: 4096 };
  return { path, json, raw, inputs, copy, river, close: () => rm(root, { recursive: true, force: true }) };
}
