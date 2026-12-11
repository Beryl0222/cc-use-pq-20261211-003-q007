import { resolve } from "node:path";
import { id, natural } from "./values.js";
import { evidence, issue, preview, readIssue, verify, type Inputs } from "./office/archive.js";
import { compare } from "./office/compare.js";
import { backlog, issueBacklog } from "./office/backlog.js";
import { dispatch, issueDispatch, verifyDispatch } from "./office/dispatch.js";
import { press, issuePress, verifyPress } from "./office/press.js";

import { kioskCards, issueKiosk, verifyKiosk, lookup } from "./office/kiosk.js";
import { reprint, issueReprint, verifyReprint } from "./office/reprint.js";

import { issuePhysical, physical } from "./office/physical.js";

function parameters(input: string[]) {
  if (input.length % 2 !== 0) {
    throw new Error("every option needs a value");
  }
  const values = new Map<string, string>();
  for (let offset = 0; offset < input.length; offset += 2) {
    const key = input[offset];
    if (!key.startsWith("--") || values.has(key) || input[offset + 1].length === 0) {
      throw new Error("invalid option " + key);
    }
    values.set(key, input[offset + 1]);
  }
  function take(key: string, otherwise?: string) {
    const item = values.get("--" + key) ?? otherwise;
    if (item === undefined) {
      throw new Error("missing --" + key);
    }
    values.delete("--" + key);
    return item;
  }
  const file = (key: string) => resolve(take(key));
  function number(key: string, otherwise?: string) {
    const raw = take(key, otherwise);
    if (!/^(0|[1-9][0-9]{0,9})$/.test(raw)) {
      throw new Error("invalid integer for --" + key);
    }
    return natural(Number(raw), key);
  }
  function core(): Inputs {
    return { guide: file("guide"), feeds: file("feeds"), width: number("width", "8192") };
  }
  function finish<T>(invoke: () => T) {
    if (values.size) {
      throw new Error("unknown option " + values.keys().next().value);
    }
    return invoke();
  }
  return { take, file, number, core, finish };
}

async function main(argv: string[]) {
  const [command, ...args] = argv;
  const { take, file, number, core, finish } = parameters(args);
  switch (command) {
    case "preview": {
      const input = core(), at = number("at");
      return finish(() => preview(input, at));
    }
    case "issue": {
      const input = core(), at = number("at"), out = file("out");
      return finish(() => issue(input, at, out));
    }
    case "verify": {
      const input = core(), report = file("report");
      return finish(() => verify(input, report));
    }
    case "evidence": {
      const report = file("report"), feeds = file("feeds"), route = id(take("route"), "route"), stop = id(take("stop"), "stop");
      return finish(() => evidence(report, feeds, route, stop));
    }
    case "read": {
      const report = file("report");
      return finish(() => readIssue(report));
    }
    case "compare": {
      const before = file("before"), after = file("after");
      return finish(() => compare(before, after));
    }
    case "backlog":
    case "issue-backlog": {
      const report = file("report"), offices = file("staffing");
      if (command === "issue-backlog") {
        const out = file("out");
        return finish(() => issueBacklog(report, offices, out));
      }
      return finish(() => backlog(report, offices));
    }
    case "press":
    case "issue-press":
    case "verify-press": {
      const report = file("report"), order = file("order");
      if (command === "issue-press") {
        const out = file("out");
        return finish(() => issuePress(report, order, out));
      }
      if (command === "verify-press") {
        const saved = file("printed");
        return finish(() => verifyPress(report, order, saved));
      }
      return finish(() => press(report, order));
    }
    case "dispatch":
    case "issue-dispatch":
    case "verify-dispatch": {
      const report = file("report"), printed = file("printed"), receipts = file("receipts");
      if (command === "verify-dispatch") {
        const archive = file("archive");
        return finish(() => verifyDispatch(report, printed, receipts, archive));
      }
      const at = number("at");
      if (command === "issue-dispatch") {
        const out = file("out");
        return finish(() => issueDispatch(report, printed, receipts, at, out));
      }
      return finish(() => dispatch(report, printed, receipts, at));
    }
    case "kiosk":
    case "issue-kiosk":
    case "verify-kiosk": {
      const report = file("report"), request = file("request");
      if (command === "issue-kiosk") {
        const out = file("out");
        return finish(() => issueKiosk(report, request, out));
      }
      if (command === "verify-kiosk") {
        const saved = file("archive");
        return finish(() => verifyKiosk(report, request, saved));
      }
      return finish(() => kioskCards(report, request));
    }
    case "lookup": {
      const archive = file("archive");
      const kiosk = id(take("kiosk"), "kiosk"), route = id(take("route"), "route");
      const at = number("at");
      return finish(() => lookup(archive, kiosk, route, at));
    }
    case "reprint":
    case "issue-reprint":
    case "verify-reprint": {
      const before = file("before"), after = file("after"), inventory = file("inventory");
      if (command === "issue-reprint") {
        const out = file("out");
        return finish(() => issueReprint(before, after, inventory, out));
      }
      if (command === "verify-reprint") {
        const saved = file("archive");
        return finish(() => verifyReprint(before, after, inventory, saved));
      }
      return finish(() => reprint(before, after, inventory));
    }
    case "physical":
    case "issue-physical": {
      const printed = file("printed"), manifest = file("manifest");
      if (command === "issue-physical") {
        const out = file("out");
        return finish(() => issuePhysical(printed, manifest, out));
      }
      return finish(() => physical(printed, manifest));
    }
    case "help":
      return finish(() => ({
        preview: "--guide FILE --feeds FILE --at MINUTE [--width BYTES]",
        issue: "--guide FILE --feeds FILE --at MINUTE --out FILE",
        evidence: "--report FILE --feeds FILE --route ROUTE --stop STOP",
        compare: "--before FILE --after FILE",
        press: "--report FILE --order FILE",
        dispatch: "--report FILE --printed FILE --receipts FILE --at MINUTE",
        kiosk: "--report FILE --request FILE",
        lookup: "--archive FILE --kiosk ID --route ROUTE --at MINUTE",
        backlog: "--report FILE --staffing FILE",
        reprint: "--before FILE --after FILE --inventory FILE",
      }));
    default:
      throw new Error("choose preview, issue, verify, evidence, compare, read, backlog, press or dispatch");
  }
}

try {
  console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
