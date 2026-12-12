import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { evidence, issue, preview } from "../src/office/archive.js";
import { backlog } from "../src/office/backlog.js";
import { issuePress } from "../src/office/press.js";
import { dispatch, issueDispatch, verifyDispatch } from "../src/office/dispatch.js";
import { framed } from "../src/ingest/records.js";
import { digest, fixture, prose } from "./fixtures.js";

// Three guides pass the mill in one review; a fourth runs on its own.
function handoverGuide() {
  return {
    format: "foldout/1", edition: "Handover",
    stops: [
      { stop: "Bridge", office: "River", minutes: 10, windows: [{ from: 25, to: 70 }] },
      { stop: "Mill", office: "Mill", minutes: 12, windows: [{ from: 30, to: 100 }] },
      { stop: "Barn", office: "Farm", minutes: 10, windows: [{ from: 40, to: 82 }] },
    ],
    links: [{ from: "Bridge", to: "Mill", minutes: 6, windows: [{ from: 28, to: 92 }] }],
    routes: [
      { route: "English", language: "en", first: 25, latest: 78, stops: ["Bridge", "Mill"] },
      { route: "FarmOnly", language: "base", first: 45, latest: 67, stops: ["Barn"] },
      { route: "MillVisit", language: "en", first: 40, latest: 90, stops: ["Mill"] },
      { route: "RiverWalk", language: "base", first: 25, latest: 78, stops: ["Bridge", "Mill"] },
    ],
  };
}

test("handover shift bills only truly missing words and collects ready guides once", async t => {
  const f = await fixture();
  t.after(f.close);

  // The old office already verified one word: Bridge's translation arrives on
  // the old office's channel with a matching source signature.
  const bridge = prose("Bridge", "base", 1, "百年石桥，请看第一块踏石。", 5);
  const bridgeEn = prose("Bridge", "en", 1, "Old stone bridge, first step.", 9, digest(bridge));
  const mill = prose("Mill", "base", 1, "磨坊的第一个水轮。", 6);
  const barn = prose("Barn", "base", 1, "农具说明：一柜蓝布。", 5);
  // The new office's handover notice arrives only half way: a truncated frame.
  const handover = { type: "closure", stop: "Mill", notice: "Handover", from: 41, to: 90, received: 12 };
  const halfNotice = framed(handover).subarray(0, 20);
  // Same stop name, but filed from a different station.
  const foreignMillEn = prose("Mill", "en", 1, "First waterwheel, old mill.", 10, digest(mill));

  await f.json("guide.json", handoverGuide());
  await f.raw("river.wire", [bridge, bridgeEn]);
  await writeFile(f.path("mill.wire"), Buffer.concat([halfNotice, framed(mill)]));
  await f.raw("farm.wire", [barn, foreignMillEn]);
  await f.json("feeds.json", { files: [
    { channel: "FarmWire", office: "Farm", file: "farm.wire" },
    { channel: "MillWire", office: "Mill", file: "mill.wire" },
    { channel: "RiverWire", office: "River", file: "river.wire" },
  ] });

  const report = f.path("review.json");
  const frozen = await issue(f.inputs, 20, report);

  // The half notice does not close the mill, the verified word needs nothing,
  // and the foreign same-named word does not count: both en guides still lack
  // the same Mill word while the ready guides stay collectable.
  assert.deepEqual(frozen.report.routes.map(row => [row.route, row.state]), [
    ["English", "needs_material"], ["FarmOnly", "available"],
    ["MillVisit", "needs_material"], ["RiverWalk", "available"],
  ]);
  assert.deepEqual(frozen.report.routes[0].issues, [{ stop: "Mill", reason: "missing" }]);
  assert.deepEqual(frozen.report.routes[2].issues, [{ stop: "Mill", reason: "missing" }]);
  assert.deepEqual(frozen.report.flagged, [
    { span: { channel: "FarmWire", from: framed(barn).length,
      to: framed(barn).length + framed(foreignMillEn).length }, reason: "wrong_office_or_stop" },
    { span: { channel: "MillWire", from: 0, to: halfNotice.length }, reason: "frame:truncated" },
  ]);

  // Tight review hours: the shared missing word is assigned once, along the
  // actual language scope; the base-only desk is never touched.
  const staffing = {
    format: "foldout-staffing/1", review: frozen.checksum,
    offices: [
      { office: "BaseDesk", languages: ["base"], capacity: 40 },
      { office: "EnDesk", languages: ["en"], capacity: 7 },
    ],
    weights: { old_base: 4, missing: 7, contested: 9 },
  };
  await f.json("staffing.json", staffing);
  const plan = await backlog(report, f.path("staffing.json"));
  assert.deepEqual(plan.todo, [
    { route: "English", stop: "Mill", language: "en", reason: "missing",
      work: 7, state: "assigned", office: "EnDesk" },
  ]);
  assert.deepEqual(plan.remaining, [
    { office: "BaseDesk", capacity: 40 }, { office: "EnDesk", capacity: 0 },
  ]);

  // The independent ready guides print; the guide with a real gap is held.
  const order = {
    format: "foldout-press-order/1", review: frozen.checksum, bound: 2000,
    pages: [
      { page: "EnglishPage", route: "English", first: 0, last: 2, language: "en", headings: true },
      { page: "FarmPage", route: "FarmOnly", first: 0, last: 1, language: "base", headings: true },
      { page: "RiverPage", route: "RiverWalk", first: 0, last: 2, language: "base", headings: true },
    ],
  };
  await f.json("order.json", order);
  const printed = f.path("printed.json");
  const made = await issuePress(report, f.path("order.json"), printed);
  assert.deepEqual(made.pack.pages.map(row => row.page), ["FarmPage", "RiverPage"]);
  assert.deepEqual(made.pack.held, [{ page: "EnglishPage", route: "English", reason: "needs_material" }]);

  // Collection: a receipt reused verbatim is recognised and counted once, a
  // mismatched signature is refused, and replay from the real inputs agrees.
  const hash = (page: string) => made.pack.pages.find(row => row.page === page)!.hash;
  const good = { ticket: "T1", stand: "Gate", page: "FarmPage", revision: hash("FarmPage"), instant: 50, copies: 4 };
  const river = { ticket: "T2", stand: "Gate", page: "RiverPage", revision: hash("RiverPage"), instant: 55, copies: 2 };
  const forged = { ticket: "T3", stand: "Gate", page: "FarmPage", revision: hash("RiverPage"), instant: 52, copies: 1 };
  const log = {
    format: "foldout-dispatch/1", press: made.digest,
    stands: [{ stand: "Gate", opens: 45, closes: 70, languages: ["base"] }],
    receipts: [good, good, river, forged],
  };
  await f.json("dispatch.json", log);
  const out = f.path("dispatch-out.json");
  const audit = await issueDispatch(report, printed, f.path("dispatch.json"), 75, out);
  assert.deepEqual(audit.audit.verified, [good, river]);
  assert.deepEqual(audit.audit.totals, [
    { key: "Gate/FarmPage", copies: 4 }, { key: "Gate/RiverPage", copies: 2 },
  ]);
  assert.deepEqual(audit.audit.issues, [{ ticket: "Gate/T3", stand: "Gate", issue: "wrong_print" }]);
  assert.equal((await verifyDispatch(report, printed, f.path("dispatch.json"), out)).verified, true);
  const origin = await evidence(report, f.inputs.feeds, "RiverWalk", "Mill");
  assert.deepEqual(Buffer.from(origin.original, "base64"), framed(mill));

  // A reused receipt that was altered before resubmission is disputed, and the
  // archived audit no longer replays from the changed log.
  log.receipts.push({ ...good, copies: 9 });
  await f.json("dispatch.json", log);
  const current = await dispatch(report, printed, f.path("dispatch.json"), 75);
  assert.equal(current.verified.some(row => row.ticket === "T1"), false);
  assert.ok(current.issues.some(row => row.issue === "disputed_receipt"));
  await assert.rejects(() => verifyDispatch(report, printed, f.path("dispatch.json"), out), /does not reproduce/);

  // Swapping in the other station's same-named word must not earn the genuine
  // word's conclusion: filed at its own station it would clear every guide and
  // leave no billable work; from the foreign station nothing changes.
  await f.raw("mill.wire", [mill, foreignMillEn]);
  await f.raw("farm.wire", [barn]);
  const genuine = await preview(f.inputs, 20);
  assert.ok(genuine.routes.every(row => row.state === "available"));
  const genuineReview = await issue(f.inputs, 20, f.path("genuine.json"));
  await f.json("staffing.json", { ...staffing, review: genuineReview.checksum });
  assert.deepEqual((await backlog(f.path("genuine.json"), f.path("staffing.json"))).todo, []);

  // Had the handover notice arrived whole, the mill would be closed to the
  // passing guides; arriving only half way, it never took effect.
  await writeFile(f.path("mill.wire"), Buffer.concat([framed(handover), framed(mill)]));
  const closed = await preview(f.inputs, 20);
  assert.deepEqual(closed.routes.find(row => row.route === "RiverWalk")!.issues,
    [{ stop: "Mill", reason: "closed_stop",
      blocker: { channel: "MillWire", from: 0, to: framed(handover).length } }]);
});
