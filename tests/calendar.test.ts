import assert from "node:assert/strict";
import { test } from "node:test";
import { closed, next, subtract } from "../src/walk/calendar.js";
import { guide } from "../src/editor/route-book.js";
import { fixture, guide as sample } from "./fixtures.js";
import { issue, preview } from "../src/office/archive.js";
import { compare } from "../src/office/compare.js";

test("notice union splits multiple independent windows and includes exact boundaries", () => {
  const available = [{ from: 10, to: 35 }, { from: 40, to: 61 }];
  const blocks = [{ from: 41, to: 51 }, { from: 12, to: 17 },
    { from: 16, to: 22 }, { from: 34, to: 42 }, { from: 55, to: 80 }];
  const actual = subtract(available, blocks);
  assert.deepEqual(actual, [{ from: 10, to: 12 }, { from: 22, to: 34 }, { from: 51, to: 55 }]);
  assert.deepEqual(next(actual, 11, 32, 2), { from: 22, to: 24, wait: 11 });
  assert.deepEqual(next(actual, 31, 54, 4), undefined);
  assert.deepEqual(next(actual, 30, 34, 4), { from: 30, to: 34, wait: 0 });
  assert.equal(closed({ from: 51, to: 55 }, blocks), false);
});

test("contradictory closure submissions are recorded and use their union for public walks", async t => {
  const f = await fixture();
  t.after(f.close);
  const closure = { type: "closure", stop: "Mill", notice: "Repair", from: 30, to: 50, received: 9 };
  await f.raw("river.wire", [...f.river, closure, { ...closure, from: 60, to: 80, received: 10 }]);
  const at = await preview(f.inputs, 15);
  assert.deepEqual(at.flagged.map(row => row.reason), ["contradictory_notice", "contradictory_notice"]);
  assert.equal(at.routes[0].issues[0].reason, "closed_stop");
  assert.equal(at.routes[1].state, "available");
});

test("invalid revised guide cannot assign routes to repeated or unknown stops", () => {
  const spec = sample();
  spec.routes[0].stops.push("Bridge");
  assert.throws(() => guide(spec), /distinct stops/);
  spec.routes[0].stops[2] = "Unknown";
  assert.throws(() => guide(spec), /unknown stop/);
  spec.routes[0].stops.pop();
  spec.stops[0].windows.push({ from: 30, to: 33 });
  assert.throws(() => guide(spec), /overlapping/);
});

test("changed walking window is reported as timing, independent of copy changes", async t => {
  const f = await fixture();
  t.after(f.close);
  const old = f.path("old.json");
  const updated = f.path("new.json");
  await issue(f.inputs, 18, old);
  const plan = sample();
  plan.links[0].windows = [{ from: 39, to: 92 }];
  await f.json("guide.json", plan);
  await issue(f.inputs, 20, updated);
  const diff = await compare(old, updated);
  assert.deepEqual(diff.details[0].changes.map(change => [change.stop, change.reason]), [["Mill", "schedule"]]);
  assert.equal(diff.details[1].needsReprint, false);
  await assert.rejects(() => compare(updated, old), /predates/);
});
