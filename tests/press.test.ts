import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { issue } from "../src/office/archive.js";
import { issuePress, press, verifyPress } from "../src/office/press.js";
import { issueDispatch, dispatch, verifyDispatch } from "../src/office/dispatch.js";
import { physical } from "../src/office/physical.js";
import { fixture, prose } from "./fixtures.js";

function page(page: string, route: string, language: string, last: number) {
  return { page, route, language, first: 0, last, headings: true };
}
async function published() {
  const f = await fixture();
  const report = f.path("frozen.json");
  const review = await issue(f.inputs, 20, report);
  const english = page("EnglishOne", "English", "en", 2);
  const rural = page("FarmOne", "FarmOnly", "base", 1);
  const form = { format: "foldout-press-order/1", review: review.checksum,
    bound: 800, pages: [english, rural] };
  await f.json("order.json", form);
  return { ...f, report, review, form, english, rural, pressInput: f.path("order.json") };
}

test("press pack reports exact UTF-8 cost, approved revision provenance and invalid page ranges", async t => {
  const f = await published();
  t.after(f.close);
  const packet = f.path("printed.json");
  f.form.pages.push(page("TooLong", "English", "en", 4));
  f.form.pages.push(page("Unknown", "Absent", "en", 1));
  f.form.pages.push(page("WrongLanguage", "FarmOnly", "en", 1));
  await f.json("order.json", f.form);
  const made = await issuePress(f.report, f.pressInput, packet);
  assert.deepEqual(made.pack.held.map(row => row.reason), ["outside_route", "no_route", "wrong_language"]);
  const first = made.pack.pages[0];
  assert.deepEqual(first.paragraphs.map(row => [row.stop, row.revision, row.source.channel]), [
    ["Bridge", 1, "RiverWire"], ["Mill", 1, "RiverWire"],
  ]);
  const second = made.pack.pages[1];
  assert.match(second.shown, /一柜蓝布/);
  assert.notEqual(second.bytes, second.shown.length);
  assert.equal(first.bytes + second.bytes, made.pack.bytes);
  assert.equal((await verifyPress(f.report, f.pressInput, packet)).digest, made.digest);
  f.form.bound = first.bytes;
  await f.json("order.json", f.form);
  const limited = await press(f.report, f.pressInput);
  assert.equal(limited.bytes, first.bytes);
  assert.equal(limited.held[0].reason, "excess_bytes");
  await assert.rejects(() => verifyPress(f.report, f.pressInput, packet), /do not reproduce/);
});

test("copies sent to a stand require its actual print revision and permitted pickup language", async t => {
  const f = await published();
  t.after(f.close);
  const storage = f.path("printed.json");
  const signed = await issuePress(f.report, f.pressInput, storage);
  const sample = (ticket: string, page: string, revision: string, instant: number) => ({
    stand: "FarmDoor", ticket, page, revision, instant, copies: 3,
  });
  const a = signed.pack.pages[0];
  const b = signed.pack.pages[1];
  const acceptable = sample("Good", b.page, b.hash, 50);
  const form = {
    format: "foldout-dispatch/1", press: signed.digest,
    stands: [{ stand: "FarmDoor", opens: 45, closes: 70, languages: ["base"] }],
    receipts: [acceptable, acceptable, sample("Outside", b.page, b.hash, 70),
      sample("Mismatch", b.page, a.hash, 50), sample("English", a.page, a.hash, 51)],
  };
  await f.json("receive.json", form);
  const out = f.path("signed-dispatch.json");
  const joint = await issueDispatch(f.report, storage, f.path("receive.json"), 75, out);
  assert.deepEqual(joint.audit.verified, [acceptable]);
  assert.deepEqual(joint.audit.totals, [{ key: "FarmDoor/FarmOne", copies: 3 }]);
  assert.deepEqual(joint.audit.issues.map(row => row.issue), ["wrong_language", "wrong_print", "stand_closed"]);
  assert.equal((await verifyDispatch(f.report, storage, f.path("receive.json"), out)).verified, true);
  form.receipts.push({ ...acceptable, copies: 8 });
  await f.json("receive.json", form);
  const current = await dispatch(f.report, storage, f.path("receive.json"), 75);
  assert.equal(current.verified.length, 0);
  assert.ok(current.issues.some(row => row.issue === "disputed_receipt"));
  await assert.rejects(() => verifyDispatch(f.report, storage, f.path("receive.json"), out), /does not reproduce/);
});

test("delivered text is checked from actual bytes and withheld routes do not make printable pages", async t => {
  const f = await published();
  t.after(f.close);
  const packet = f.path("printed.json");
  const issued = await issuePress(f.report, f.pressInput, packet);
  const english = issued.pack.pages[0];
  await writeFile(f.path("page.txt"), english.shown);
  const manifest = { format: "foldout-physical/1", press: issued.digest,
    proofs: [{ page: english.page, path: "page.txt" }] };
  await f.json("delivered.json", manifest);
  const a = await physical(packet, f.path("delivered.json"));
  assert.deepEqual(a.received, [{ page: english.page, size: english.bytes, state: "verified" }]);
  assert.deepEqual(a.missing, ["FarmOne"]);
  await writeFile(f.path("page.txt"), english.shown.replace("Stone", "Stony"));
  const b = await physical(packet, f.path("delivered.json"));
  assert.equal(b.received[0].state, "digest");
  await writeFile(f.path("page.txt"), english.shown + "x");
  assert.equal((await physical(packet, f.path("delivered.json"))).received[0].state, "size");
  await f.raw("river.wire", [...f.river, prose("Bridge", "base", 2, "换了中文稿", 25)]);
  const current = await issue(f.inputs, 26, f.path("current.json"));
  await f.json("order.json", { ...f.form, review: current.checksum });
  const safe = await press(f.path("current.json"), f.pressInput);
  assert.deepEqual(safe.pages.map(item => item.page), ["FarmOne"]);
  assert.deepEqual(safe.held.map(item => item.reason), ["needs_material"]);
});
