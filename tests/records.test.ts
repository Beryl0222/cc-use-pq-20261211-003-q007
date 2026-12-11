import assert from "node:assert/strict";
import { test } from "node:test";
import { framed, Records, sha256, type Frame } from "../src/ingest/records.js";

function read(parts: Uint8Array[]) {
  const rows: Frame[] = [];
  const stream = new Records("Guide", item => rows.push(item));
  for (const input of parts) {
    stream.push(input);
  }
  stream.finish();
  return rows;
}

test("the source range and JSON are invariant under every possible two-piece split", () => {
  const values = [
    { title: "磨坊𠀀", text: 'value "quoted"\nline' },
    { options: [true, false], inner: { label: "石桥" } },
  ];
  const parts = values.map(framed);
  const data = Buffer.concat(parts);
  const expected = [
    { span: { channel: "Guide", from: 0, to: parts[0].length },
      value: values[0], bytes: Buffer.byteLength(JSON.stringify(values[0])), digest: sha256(JSON.stringify(values[0])) },
    { span: { channel: "Guide", from: parts[0].length, to: data.length },
      value: values[1], bytes: Buffer.byteLength(JSON.stringify(values[1])), digest: sha256(JSON.stringify(values[1])) },
  ];
  assert.deepEqual(read([data]), expected);
  for (let split = 0; split <= data.length; split++) {
    assert.deepEqual(read([data.subarray(0, split), data.subarray(split)]), expected);
  }
  assert.deepEqual(read([...data].map(value => Buffer.from([value]))), expected);
});

test("damaged quote state cannot donate a false end to a following valid frame", () => {
  const partial = Buffer.from([30, 123, 27]);
  const good = framed({ close: true });
  const result = read([partial, good]);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], { span: { channel: "Guide", from: 0, to: 3 }, reason: "escape" });
  assert.deepEqual(result[1].span, { channel: "Guide", from: 3, to: 3 + good.length });
  assert.deepEqual("value" in result[1] && result[1].value, { close: true });
});

test("a complete invalid frame and the following fragment each report different ranges", () => {
  const input = Buffer.from([30, 255, 31, 32, 30, 123]);
  const rows = read([...input].map(byte => Buffer.from([byte])));
  assert.deepEqual(rows, [
    { span: { channel: "Guide", from: 0, to: 3 }, reason: "payload" },
    { span: { channel: "Guide", from: 4, to: 6 }, reason: "truncated" },
  ]);
});

test("escaped reserved ASCII can be represented in the framed bytes and still undergo JSON validation", () => {
  const literal = Buffer.from([30, 34, 27, 30 ^ 32, 34, 31]);
  const valid = framed(JSON.stringify({ type: "normal" }));
  const output = read([literal.subarray(0, 3), literal.subarray(3), valid]);
  assert.equal(output.length, 2);
  assert.deepEqual(output[0], { span: { channel: "Guide", from: 0, to: literal.length }, reason: "payload" });
  assert.equal(output[1].span.from, literal.length);
  assert.ok("value" in output[1]);
});

test("overflow drops one record and preserves later exact offsets", () => {
  const large = Buffer.concat([Buffer.from([30, 34]), Buffer.alloc(17000, 97), Buffer.from([34, 31])]);
  const safe = framed("received");
  const all = Buffer.concat([large, safe]);
  const pieces = [];
  for (let i = 0; i < all.length; i += 77) {
    pieces.push(all.subarray(i, i + 77));
  }
  assert.deepEqual(read(pieces), [
    { reason: "oversize", span: { channel: "Guide", from: 0, to: large.length } },
    { value: "received", bytes: 10, digest: sha256('"received"'), span: { channel: "Guide", from: large.length, to: all.length } },
  ]);
});

test("preamble is located separately and a closed decoder refuses further input", () => {
  const out: Frame[] = [];
  const input = new Records("Guide", record => out.push(record));
  const head = Buffer.from("  noise\n");
  input.push(head);
  input.push(framed(["current"]));
  input.finish();
  input.finish();
  assert.deepEqual(out[0], { span: { channel: "Guide", from: 2, to: head.length }, reason: "preamble" });
  assert.equal(out.length, 2);
  assert.throws(() => input.push(Buffer.from([30])), /input ended/);
});
