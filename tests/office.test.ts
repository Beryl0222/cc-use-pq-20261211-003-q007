import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { issue } from "../src/office/archive.js";
import { backlog } from "../src/office/backlog.js";
import { issueKiosk, lookup, verifyKiosk } from "../src/office/kiosk.js";
import { issueReprint, reprint, verifyReprint } from "../src/office/reprint.js";
import { fixture, prose } from "./fixtures.js";

test("staffing plans distinguish missing staff from insufficient capacity", async t => {
  const f = await fixture();
  t.after(f.close);
  await f.raw("river.wire", [f.copy.bridge, f.copy.millTranslation]);
  const file = f.path("archive.json");
  const frozen = await issue(f.inputs, 20, file);
  const request = f.path("staff.json");
  const form = { format: "foldout-staffing/1", review: frozen.checksum,
    offices: [{ office: "Translation", capacity: 10, languages: ["en"] }],
    weights: { old_base: 8, missing: 9, contested: 13 } };
  await f.json("staff.json", form);
  const results = await backlog(file, request);
  assert.deepEqual(results.todo.map(row => [row.route, row.stop, row.state]), [
    ["English", "Bridge", "assigned"], ["English", "Mill", "no_capacity"], ["RiverWalk", "Mill", "no_office"],
  ]);
  assert.deepEqual(results.remaining, [{ office: "Translation", capacity: 1 }]);
});

test("the pickup card expires at the last feasible walk start and retains independent cards", async t => {
  const f = await fixture();
  t.after(f.close);
  const report = f.path("guide-public.json");
  const approved = await issue(f.inputs, 20, report);
  const input = f.path("kiosk.json"), saved = f.path("cards.json");
  const plan = {
    format: "foldout-pickup/1", report: approved.checksum,
    kiosks: [
      { kiosk: "Coach", routes: ["English", "English", "Unknown", "FarmOnly"],
        hours: { from: 15, to: 30 }, languages: ["en"] },
      { kiosk: "Later", routes: ["FarmOnly"], hours: { from: 46, to: 55 }, languages: ["base"] },
    ],
  };
  await f.json("kiosk.json", plan);
  const signed = await issueKiosk(report, input, saved);
  assert.deepEqual(signed.record.cards.map(row => [row.route, row.date]), [["English", { from: 20, to: 26 }]]);
  assert.deepEqual(signed.record.pending.map(row => row.reason), ["requested_twice", "unknown_route", "language", "window"]);
  assert.equal((await lookup(saved, "Coach", "English", 25)).state, "available");
  assert.equal((await lookup(saved, "Coach", "English", 26)).state, "outside_pickup");
  assert.equal((await lookup(saved, "Coach", "Unknown", 20)).state, "not_issued");
  assert.equal((await verifyKiosk(report, input, saved)).verified, true);
});

test("reprint queue preserves unaffected stock and avoids promising unavailable new guides", async t => {
  const f = await fixture();
  t.after(f.close);
  const update = prose("Bridge", "base", 2, "告知变动", 23);
  await f.raw("river.wire", [...f.river, update]);
  const from = f.path("first.json"), to = f.path("later.json");
  const original = await issue(f.inputs, 20, from);
  await issue(f.inputs, 25, to);
  const stock = f.path("stock.json"), record = f.path("reprint.json");
  const inputs = { format: "foldout-printed-inventory/1", old: original.checksum, runLimit: 20,
    locations: [
      { location: "Int", route: "English", quantity: 25, edition: "FirstPrint", firstReceived: 20 },
      { location: "Field", route: "FarmOnly", quantity: 12, edition: "FirstPrint", firstReceived: 20 },
      { location: "Town", route: "RiverWalk", quantity: 9, edition: "FirstPrint", firstReceived: 20 },
      { location: "Hill", route: "RiverWalk", quantity: 17, edition: "FirstPrint", firstReceived: 22 },
      { location: "Wrong", route: "RiverWalk", quantity: 1, edition: "Other", firstReceived: 22 },
    ] };
  await f.json("stock.json", inputs);
  const print = await issueReprint(from, to, stock, record);
  assert.deepEqual(print.queue.records.map(row => [row.location, row.status, row.replacement]), [
    ["Field", "unchanged", 0], ["Int", "hold_for_material", 0], ["Town", "replace", 9],
    ["Hill", "capacity", 0], ["Wrong", "unknown_inventory", 0],
  ]);
  assert.equal(print.queue.remaining, 11);
  assert.equal((await verifyReprint(from, to, stock, record)).verified, true);
  inputs.runLimit = 26;
  await f.json("stock.json", inputs);
  assert.equal((await reprint(from, to, stock)).records[3].status, "replace");
  await assert.rejects(() => verifyReprint(from, to, stock, record), /differs/);
});

test("CLI validates options and uses the same signed output as the library", async t => {
  const f = await fixture();
  t.after(f.close);
  const flags = ["--guide", f.inputs.guide, "--feeds", f.inputs.feeds, "--width", "1"];
  const execute = (...argv: string[]) => spawnSync(process.execPath, ["dist/src/cli.js", ...argv], { encoding: "utf8" });
  const invalid = execute("preview", ...flags, "--at", "20", "--unknown", "y");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /unknown option/);
  const file = f.path("signed.json");
  const valid = execute("issue", ...flags, "--at", "20", "--out", file);
  assert.equal(valid.status, 0);
  const again = execute("verify", ...flags, "--report", file);
  assert.equal(again.status, 0);
  assert.equal(JSON.parse(again.stdout).checksum, JSON.parse(valid.stdout).checksum);
});
