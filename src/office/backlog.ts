import { fields, id, list, natural, order, positive, unique } from "../values.js";
import { readJson } from "../files.js";
import { fingerprint, readIssue, writeOnce } from "./archive.js";

interface Role {
  office: string;
  languages: Set<string>;
  capacity: number;
}
interface Allocation {
  route: string;
  stop: string;
  language: string;
  reason: string;
  work: number;
  state: "assigned" | "no_office" | "no_capacity";
  office?: string;
}

function role(value: unknown): Role {
  const row = fields(value, ["office", "languages", "capacity"], "editing office");
  const codes = list(row.languages, 80, raw => id(raw, "language"));
  if (codes.length === 0 || codes.length !== new Set(codes).size) {
    throw new Error("editing languages are empty or repeated");
  }
  return { office: id(row.office, "office"), languages: new Set(codes),
    capacity: natural(row.capacity, "review minutes") };
}
const chapterIssues = new Set(["old_base", "missing", "contested"]);

export async function backlog(report: string, staffing: string) {
  const [review, raw] = await Promise.all([readIssue(report), readJson(staffing)]);
  const row = fields(raw, ["format", "review", "offices", "weights"], "staffing plan");
  if (row.format !== "foldout-staffing/1" || row.review !== review.checksum) {
    throw new Error("staffing order refers to a different review");
  }
  const offices = list(row.offices, 250, role).sort((a, b) => order(a.office, b.office));
  unique(offices, row => row.office, "staff office");
  const weights = fields(row.weights, [...chapterIssues], "effort weights");
  const todo: Allocation[] = [];
  const already = new Set<string>();
  for (const route of review.report.routes) {
    for (const item of route.issues) {
      if (!chapterIssues.has(item.reason)) {
        continue;
      }
      const identity = item.stop + "/" + route.language + "/" + item.reason;
      if (already.has(identity)) {
        continue;
      }
      already.add(identity);
      const work = positive(weights[item.reason], "editing minutes");
      const possible = offices.filter(office => office.languages.has(route.language));
      const office = possible.find(office => office.capacity >= work);
      const entry = { route: route.route, stop: item.stop, language: route.language, reason: item.reason, work };
      if (office) {
        office.capacity -= work;
        todo.push({ ...entry, state: "assigned", office: office.office });
      } else {
        todo.push({ ...entry, state: possible.length ? "no_capacity" : "no_office" });
      }
    }
  }
  return { format: "foldout-backlog/1", review: review.checksum, staffing: fingerprint(raw), todo,
    remaining: offices.map(({ office, capacity }) => ({ office, capacity })) };
}

export async function issueBacklog(report: string, staffing: string, out: string) {
  const reportData = await backlog(report, staffing);
  const envelope = { checksum: fingerprint(reportData), report: reportData };
  await writeOnce(out, envelope);
  return envelope;
}
