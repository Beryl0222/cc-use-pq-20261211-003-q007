import { readJson } from "../files.js";
import { canonical, fields, id, list, natural, order, positive, sha, unique } from "../values.js";
import { fingerprint, readIssue, writeOnce } from "./archive.js";
import { readPress } from "./press.js";

interface Receipt {
  ticket: string;
  stand: string;
  page: string;
  revision: string;
  instant: number;
  copies: number;
}
interface Stand {
  stand: string;
  opens: number;
  closes: number;
  languages: string[];
}

function stand(raw: unknown): Stand {
  const row = fields(raw, ["stand", "opens", "closes", "languages"], "dispatch stand");
  const opens = natural(row.opens, "open minute");
  const closes = natural(row.closes, "closing minute");
  if (closes <= opens) {
    throw new Error("dispatch stand closes before opening");
  }
  const languages = list(row.languages, 50, item => id(item, "stand language"));
  if (!languages.length || new Set(languages).size !== languages.length) {
    throw new Error("invalid dispatch languages");
  }
  return { stand: id(row.stand, "stand"), opens, closes, languages };
}

function receipt(raw: unknown): Receipt {
  const row = fields(raw, ["ticket", "stand", "page", "revision", "instant", "copies"], "paper dispatch");
  return { ticket: id(row.ticket, "dispatch number"), stand: id(row.stand, "stand"), page: id(row.page, "page"),
    revision: sha(row.revision, "expected printed page digest"),
    instant: natural(row.instant, "dispatch minute"), copies: positive(row.copies, "copies", 10000) };
}

export async function dispatch(report: string, printed: string, evidence: string, currentAt: number) {
  const [review, issue, raw] = await Promise.all([readIssue(report), readPress(printed), readJson(evidence)]);
  natural(currentAt, "dispatch cutoff");
  if (issue.pack.review !== review.checksum || currentAt < review.report.cutoff) {
    throw new Error("wrong press proof or verification minute");
  }
  const form = fields(raw, ["format", "press", "stands", "receipts"], "dispatch log");
  if (form.format !== "foldout-dispatch/1" || form.press !== issue.digest) {
    throw new Error("dispatch log refers to a different press issue");
  }
  const stands = unique(list(form.stands, 100, stand), row => row.stand, "stand");
  const receipts = list(form.receipts, 8000, receipt).filter(row => row.instant <= currentAt);
  const pages = new Map(issue.pack.pages.map(row => [row.page, row]));
  const verified: Receipt[] = [];
  const issues: Array<{ ticket: string; stand: string; issue: string }> = [];
  const groups = new Map<string, Receipt[]>();
  for (const item of receipts) {
    const key = item.stand + "/" + item.ticket;
    const prior = groups.get(key) ?? [];
    prior.push(item);
    groups.set(key, prior);
  }
  for (const [key, rows] of [...groups].sort(([a], [b]) => order(a, b))) {
    const first = rows[0];
    const configured = stands.get(first.stand);
    const page = pages.get(first.page);
    let reason: string | undefined;
    if (!configured) {
      reason = "unknown_stand";
    } else if (rows.some(row => canonical(row) !== canonical(first))) {
      reason = "disputed_receipt";
    } else if (!page || page.hash !== first.revision) {
      reason = "wrong_print";
    } else if (!configured.languages.includes(page.language)) {
      reason = "wrong_language";
    } else if (first.instant < Math.max(configured.opens, review.report.cutoff) || first.instant >= configured.closes) {
      reason = "stand_closed";
    } else {
      verified.push(first);
    }
    if (reason) {
      issues.push({ ticket: key, stand: first.stand, issue: reason });
    }
  }
  const inventory = new Map<string, number>();
  for (const item of verified) {
    const key = item.stand + "/" + item.page;
    inventory.set(key, (inventory.get(key) ?? 0) + item.copies);
  }
  return { format: "foldout-dispatch-audit/1", cutoff: currentAt, press: issue.digest, review: review.checksum,
    input: fingerprint(raw), verified, issues, totals: [...inventory].map(([key, copies]) => ({ key, copies })) };
}

export async function issueDispatch(report: string, printed: string, receipts: string, cutoff: number, out: string) {
  const audit = await dispatch(report, printed, receipts, cutoff);
  const envelope = { checksum: fingerprint(audit), audit };
  await writeOnce(out, envelope);
  return envelope;
}

export async function verifyDispatch(report: string, printed: string, receipts: string, out: string) {
  const sealed = fields(await readJson(out), ["checksum", "audit"], "dispatch proof");
  const audit = fields(sealed.audit, ["format", "cutoff", "press", "review", "input", "verified", "issues", "totals"], "archived dispatch");
  if (audit.format !== "foldout-dispatch-audit/1" || fingerprint(audit) !== sealed.checksum) {
    throw new Error("invalid dispatch proof");
  }
  const rebuilt = await dispatch(report, printed, receipts, natural(audit.cutoff, "archived dispatch cutoff"));
  if (fingerprint(rebuilt) !== sealed.checksum) {
    throw new Error("dispatch source does not reproduce the archived proof");
  }
  return { verified: true, checksum: sealed.checksum };
}
