import assert from "node:assert/strict";
import { readFile, writeFile, symlink } from "node:fs/promises";
import { test } from "node:test";
import { evidence, issue, preview, readIssue, verify } from "../src/office/archive.js";
import { compare } from "../src/office/compare.js";
import { framed } from "../src/ingest/records.js";
import { digest, fixture, guide, prose } from "./fixtures.js";

test("each walking route remains identical through bytewise reads and history replay", async t => {
  const f = await fixture();
  t.after(f.close);
  const path = f.path("walk.json");
  let outcome = await issue({ ...f.inputs, width: 1 }, 20, path);
  assert.deepEqual(outcome.report.routes.map(row => [row.route, row.state]), [
    ["English", "available"], ["FarmOnly", "available"], ["RiverWalk", "available"],
  ]);
  assert.deepEqual(outcome.report.routes[0].ribbon.map(row => [row.stop, row.visit.from, row.visit.to]), [
    ["Bridge", 25, 35], ["Mill", 41, 56],
  ]);
  assert.deepEqual(outcome.report.routes[0].ribbon[1].walk, { from: 35, to: 41, wait: 0 });
  const origin = await evidence(path, f.inputs.feeds, "English", "Mill");
  assert.deepEqual(Buffer.from(origin.original, "base64"), framed(f.copy.millTranslation));
  assert.equal((await verify(f.inputs, path)).checksum, outcome.checksum);
  await assert.rejects(() => issue(f.inputs, 20, path), /EEXIST/);
  assert.equal((await readIssue(path)).checksum, outcome.checksum);
});

test("late new base copy invalidates just the outdated translation in the new foldout", async t => {
  const f = await fixture();
  t.after(f.close);
  const update = prose("Bridge", "base", 2, "脚下的石桥护栏已更新。", 23);
  const translation = prose("Bridge", "en", 2, "The bridge has new railings.", 27, digest(update));
  await f.raw("river.wire", [...f.river, update, translation]);
  const old = f.path("old.json");
  const next = f.path("changed.json");
  const a = await issue(f.inputs, 20, old);
  const b = await issue(f.inputs, 25, next);
  assert.deepEqual(a.report.routes[0].issues, []);
  assert.deepEqual(b.report.routes[0].issues, [{ stop: "Bridge", reason: "old_base" }]);
  assert.equal(b.report.routes[1].state, "available");
  const diff = await compare(old, next);
  assert.deepEqual(diff.details.map(row => [row.route, row.needsReprint]), [
    ["English", true], ["FarmOnly", false], ["RiverWalk", true],
  ]);
  assert.equal((await preview(f.inputs, 28)).routes[0].ribbon[0].text, translation.text);
  assert.equal((await verify(f.inputs, old)).verified, true);
});

test("received closures split the actual window without treating its end as closed", async t => {
  const f = await fixture();
  t.after(f.close);
  const closure = { type: "closure", stop: "Mill", notice: "Clean", from: 40, to: 52, received: 21 };
  await f.raw("river.wire", [...f.river, closure]);
  const past = await preview(f.inputs, 20);
  const current = await preview(f.inputs, 21);
  assert.equal(past.routes[0].ribbon[1].visit.from, 41);
  assert.deepEqual(current.routes[0].ribbon[1].visit, { from: 52, to: 67, wait: 11 });
  assert.equal(current.routes[0].state, "available");
  await f.raw("river.wire", [...f.river, { ...closure, to: 72 }]);
  const noTime = await preview(f.inputs, 21);
  assert.equal(noTime.routes[0].state, "needs_material");
  assert.equal(noTime.routes[0].issues[0].reason, "closed_stop");
  assert.equal(noTime.routes[0].issues[0].blocker?.channel, "RiverWire");
  assert.equal(noTime.routes[1].state, "available");
});

test("two equally ranked drafts with opposing text hold that stop and do not use first arrival", async t => {
  const f = await fixture();
  t.after(f.close);
  const correction = { ...f.copy.bridge, text: "另一稿", received: 8 };
  await f.raw("river.wire", [...f.river, correction]);
  const conflicting = await preview(f.inputs, 20);
  assert.deepEqual(conflicting.routes[2].issues, [{ stop: "Bridge", reason: "contested" }]);
  assert.deepEqual(conflicting.routes[2].ribbon.map(row => row.stop), ["Mill"]);
  assert.equal(conflicting.routes[1].ribbon[0].text, f.copy.barn.text);
  await f.raw("river.wire", [correction, ...f.river]);
  assert.deepEqual((await preview(f.inputs, 20)).routes[2].issues, conflicting.routes[2].issues);
});

test("another office cannot close a station and independently valid input continues after a fragment", async t => {
  const f = await fixture();
  t.after(f.close);
  const hostile = { type: "closure", stop: "Bridge", notice: "Wrong", from: 20, to: 100, received: 5 };
  await f.raw("farm.wire", [hostile, f.copy.barn]);
  await writeFile(f.path("river.wire"), Buffer.concat([Buffer.from([30, 123]), ...f.river.map(framed)]));
  const report = await preview({ ...f.inputs, width: 1 }, 20);
  assert.equal(report.routes[0].state, "available");
  assert.deepEqual(report.flagged.map(row => row.reason), ["wrong_office_or_stop", "frame:truncated"]);
  const source = report.routes[0].ribbon[0].source;
  assert.equal(source.from, 2 + framed(f.copy.bridge).length + framed(f.copy.mill).length);
});

test("walk opening and directional links constrain the full trip rather than its first stop", async t => {
  const f = await fixture();
  t.after(f.close);
  const settings = guide();
  settings.links[0].windows = [{ from: 37, to: 44 }];
  await f.json("guide.json", settings);
  const result = await preview(f.inputs, 20);
  assert.deepEqual(result.routes[0].ribbon[1].walk, { from: 37, to: 43, wait: 2 });
  settings.links[0].windows = [{ from: 85, to: 96 }];
  await f.json("guide.json", settings);
  assert.deepEqual((await preview(f.inputs, 20)).routes[0].issues, [{ stop: "Mill", reason: "closed_link" }]);
  settings.links[0].from = "Mill";
  settings.links[0].to = "Bridge";
  await f.json("guide.json", settings);
  assert.deepEqual((await preview(f.inputs, 20)).routes[0].issues, [{ stop: "Mill", reason: "disconnected" }]);
});

test("original content change invalidates both foldout replay and raw extract", async t => {
  const f = await fixture();
  t.after(f.close);
  const path = f.path("frozen.json");
  await issue(f.inputs, 20, path);
  const old = await readFile(f.path("river.wire"));
  await writeFile(f.path("river.wire"), Buffer.concat([old, Buffer.from("x")]));
  await assert.rejects(() => evidence(path, f.inputs.feeds, "English", "Bridge"), /does not match/);
  await assert.rejects(() => verify(f.inputs, path), /does not reproduce/);
});

test("source paths and registration widths are checked before reading", async t => {
  const f = await fixture();
  t.after(f.close);
  await assert.rejects(() => preview({ ...f.inputs, width: 0 }, 20), /positive/);
  await symlink("river.wire", f.path("link.wire"));
  await f.json("feeds.json", { files: [
    { channel: "A", office: "River", file: "river.wire" }, { channel: "B", office: "River", file: "link.wire" },
  ] });
  await assert.rejects(() => preview(f.inputs, 20), /physical input referenced/);
});
