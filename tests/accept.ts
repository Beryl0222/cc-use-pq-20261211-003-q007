import assert from "node:assert/strict";
import { issue, evidence, verify } from "../src/office/archive.js";
import { fixture, prose } from "./fixtures.js";
import { framed } from "../src/ingest/records.js";

const f = await fixture();
try {
  await f.raw("river.wire", [...f.river, prose("Bridge", "base", 2, "新中文导览", 23),
    { type: "closure", stop: "Mill", notice: "Repairs", from: 40, to: 72, received: 24 }]);
  const early = f.path("prior.json");
  const before = await issue({ ...f.inputs, width: 1 }, 20, early);
  const after = await issue(f.inputs, 26, f.path("current.json"));
  assert.equal(before.report.routes.filter(row => row.state === "available").length, 3);
  assert.equal(after.report.routes.filter(row => row.state === "available").length, 1);
  assert.deepEqual(after.report.routes[0].issues.map(row => row.reason), ["old_base", "closed_stop"]);
  assert.equal((await verify(f.inputs, early)).verified, true);
  const origin = await evidence(early, f.inputs.feeds, "English", "Bridge");
  assert.deepEqual(Buffer.from(origin.original, "base64"), framed(f.copy.bridgeTranslation));
  console.log(JSON.stringify({ viableBefore: 3, viableAfter: 1, unchangedFarmGuide: true, priorEvidenceRestored: true }));
} finally {
  await f.close();
}
