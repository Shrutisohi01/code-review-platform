import type { Case, Category, Role } from "./loader";

export interface Region {
  start: number;
  end: number;
}

export interface RawAnswer {
  choice: string;
  probabilities: Record<string, number>;
}

export type Truth = "positive" | "negative" | "ignored";

/** One question the engine asked about one region of one file, with JEV's answer and the ground truth. */
export interface Observation {
  caseId: string;
  role: Role;
  pair?: string;
  region: Region;
  category: Category;
  choice: string;
  pNone: number;
  /** The engine's own rule: flagged unless the choice is "none" or P(none) >= 0.5. */
  flagged: boolean;
  truth: Truth;
}

const SEVERITIES = ["low", "medium", "high", "critical"];

export const isFlagged = (choice: string, pNone: number): boolean => choice !== "none" && pNone < 0.5 && SEVERITIES.includes(choice);

export function truthFor(c: Case, region: Region, category: Category): Truth {
  const overlaps = (d: { startLine: number; endLine: number }) => d.endLine >= region.start && d.startLine <= region.end;
  if (c.defects.some((d) => overlaps(d) && d.category === category)) return "positive";
  if (c.defects.some((d) => overlaps(d) && d.also.includes(category))) return "ignored";
  return "negative";
}

/** `questions` maps the engine's question id (r<region>_<category>) to its answer. */
export function buildObservations(c: Case, regions: Region[], categories: Category[], answers: Record<string, RawAnswer | undefined>): Observation[] {
  const out: Observation[] = [];
  regions.forEach((region, ri) => {
    for (const category of categories) {
      const a = answers[`r${ri}_${category}`];
      if (!a) continue; // not answered (request failed or region beyond the per-request limit)
      const pNone = a.probabilities["none"] ?? 0;
      out.push({ caseId: c.id, role: c.role, pair: c.pair, region, category, choice: a.choice, pNone, flagged: isFlagged(a.choice, pNone), truth: truthFor(c, region, category) });
    }
  });
  return out;
}

// ------------------------------------------------------------------ statistics

export interface Interval {
  value: number | null;
  low: number | null;
  high: number | null;
  n: number;
}

/** Wilson score interval for a proportion (95%). */
export function wilson(k: number, n: number): Interval {
  if (n === 0) return { value: null, low: null, high: null, n };
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { value: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half), n };
}

export interface Confusion {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
}

export function confusion(obs: Observation[], flag: (o: Observation) => boolean = (o) => o.flagged): Confusion {
  const c: Confusion = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const o of obs) {
    if (o.truth === "ignored") continue;
    const f = flag(o);
    if (o.truth === "positive") f ? c.tp++ : c.fn++;
    else f ? c.fp++ : c.tn++;
  }
  return c;
}

export interface Rates {
  counts: Confusion;
  precision: Interval;
  recall: Interval;
  /** False positive rate: flagged share of questions with no labelled defect. */
  fpr: Interval;
  f1: number | null;
}

export function rates(counts: Confusion): Rates {
  const precision = wilson(counts.tp, counts.tp + counts.fp);
  const recall = wilson(counts.tp, counts.tp + counts.fn);
  const p = precision.value;
  const r = recall.value;
  return { counts, precision, recall, fpr: wilson(counts.fp, counts.fp + counts.tn), f1: p !== null && r !== null && p + r > 0 ? (2 * p * r) / (p + r) : null };
}

/** Area under the ROC curve of score = 1 - P(none): probability a random defect scores above a random non-defect. */
export function auc(obs: Observation[]): number | null {
  const pos = obs.filter((o) => o.truth === "positive").map((o) => 1 - o.pNone);
  const neg = obs.filter((o) => o.truth === "negative").map((o) => 1 - o.pNone);
  if (!pos.length || !neg.length) return null;
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

// --------------------------------------------------------------------- summary

export interface PairResult {
  pair: string;
  buggyCaught: boolean;
  fixedClean: boolean;
  fixedCleanInCategory: boolean;
}

export interface Summary {
  questions: number;
  ignored: number;
  overall: Rates;
  byCategory: Record<string, Rates>;
  /** A region counts as flagged if any category flagged it; truth is whether it holds any labelled defect. */
  regionDetection: Rates;
  filesFlagged: Record<Role, Interval>;
  pairs: { total: number; discriminated: number; buggyCaught: number; fixedClean: number; results: PairResult[] };
  auc: number | null;
  thresholds: { threshold: number; rates: Rates }[];
  severity: { truth: Truth; severity: string; count: number }[];
  falsePositives: Observation[];
  misses: Observation[];
}

export const THRESHOLDS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

export function summarize(obs: Observation[]): Summary {
  const scored = obs.filter((o) => o.truth !== "ignored");
  const categories = [...new Set(obs.map((o) => o.category))].sort();

  // Region-level detection regardless of category.
  const regions = new Map<string, { defect: boolean; flagged: boolean }>();
  for (const o of obs) {
    const key = `${o.caseId}|${o.region.start}`;
    const cur = regions.get(key) ?? { defect: false, flagged: false };
    cur.defect ||= o.truth === "positive" || o.truth === "ignored";
    cur.flagged ||= o.flagged;
    regions.set(key, cur);
  }
  const rc: Confusion = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const r of regions.values()) r.defect ? (r.flagged ? rc.tp++ : rc.fn++) : r.flagged ? rc.fp++ : rc.tn++;

  // Files flagged, by role.
  const caseIds = new Map<string, { role: Role; flagged: boolean }>();
  for (const o of obs) {
    const cur = caseIds.get(o.caseId) ?? { role: o.role, flagged: false };
    cur.flagged ||= o.flagged;
    caseIds.set(o.caseId, cur);
  }
  const filesFlagged = {} as Record<Role, Interval>;
  for (const role of ["buggy", "fixed", "clean"] as Role[]) {
    const mine = [...caseIds.values()].filter((c) => c.role === role);
    filesFlagged[role] = wilson(mine.filter((c) => c.flagged).length, mine.length);
  }

  // Pairs: caught the defect in its labelled category, and left the fixed twin alone.
  const pairIds = [...new Set(obs.filter((o) => o.pair).map((o) => o.pair!))];
  const results: PairResult[] = [];
  for (const pair of pairIds) {
    const buggy = obs.filter((o) => o.pair === pair && o.role === "buggy");
    const fixed = obs.filter((o) => o.pair === pair && o.role === "fixed");
    if (!buggy.length || !fixed.length) continue;
    const cats = new Set(buggy.filter((o) => o.truth === "positive").map((o) => o.category));
    results.push({
      pair,
      buggyCaught: buggy.some((o) => o.truth === "positive" && o.flagged),
      fixedClean: !fixed.some((o) => o.flagged),
      fixedCleanInCategory: !fixed.some((o) => o.flagged && cats.has(o.category)),
    });
  }

  const severity: Summary["severity"] = [];
  for (const o of obs.filter((x) => x.flagged && x.truth !== "ignored")) {
    const hit = severity.find((s) => s.truth === o.truth && s.severity === o.choice);
    if (hit) hit.count++;
    else severity.push({ truth: o.truth, severity: o.choice, count: 1 });
  }

  return {
    questions: scored.length,
    ignored: obs.length - scored.length,
    overall: rates(confusion(scored)),
    byCategory: Object.fromEntries(categories.map((c) => [c, rates(confusion(scored.filter((o) => o.category === c)))])),
    regionDetection: rates(rc),
    filesFlagged,
    pairs: {
      total: results.length,
      discriminated: results.filter((r) => r.buggyCaught && r.fixedClean).length,
      buggyCaught: results.filter((r) => r.buggyCaught).length,
      fixedClean: results.filter((r) => r.fixedClean).length,
      results,
    },
    auc: auc(scored),
    thresholds: THRESHOLDS.map((threshold) => ({ threshold, rates: rates(confusion(scored, (o) => 1 - o.pNone >= threshold)) })),
    severity: severity.sort((a, b) => a.truth.localeCompare(b.truth) || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)),
    falsePositives: scored.filter((o) => o.flagged && o.truth === "negative"),
    misses: scored.filter((o) => !o.flagged && o.truth === "positive"),
  };
}

// ----------------------------------------------------------------------- report

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(0)}%`);
const iv = (i: Interval) => (i.value === null ? "n/a" : `${pct(i.value)} (95% CI ${pct(i.low)}-${pct(i.high)}, n=${i.n})`);

export interface ReportMeta {
  model: string | null;
  startedAt: string;
  cases: number;
  requests: number;
  creditsCharged: number | null;
  inputTokens: number | null;
  failedCases: string[];
}

export function renderReport(s: Summary, meta: ReportMeta): string {
  const row = (name: string, r: Rates) => `| ${name} | ${r.counts.tp} | ${r.counts.fp} | ${r.counts.fn} | ${r.counts.tn} | ${iv(r.precision)} | ${iv(r.recall)} | ${pct(r.fpr.value)} |`;
  const L: string[] = [];
  L.push("# Review quality evaluation", "");
  L.push(`Run: ${meta.startedAt}. Model: ${meta.model ?? "unknown"}. ${meta.cases} files, ${meta.requests} JEV requests, ${s.questions} scored questions (${s.ignored} ignored as ambiguous).`);
  L.push(`Cost: ${meta.creditsCharged === null ? "credits unavailable" : meta.creditsCharged + " credits"}${meta.inputTokens === null ? "" : `, ${meta.inputTokens} input tokens`}.`);
  if (meta.failedCases.length) L.push("", `**Incomplete: ${meta.failedCases.length} file(s) failed and are excluded:** ${meta.failedCases.join(", ")}.`);
  L.push("", "Rule under test: a question is flagged when JEV's choice is not `none` and P(none) < 0.5 (the app's rule). A question is a true positive when the region overlaps a labelled defect of that category.", "");
  L.push("## Question level (file x 20-line region x category)", "", "| Slice | TP | FP | FN | TN | Precision | Recall | False positive rate |", "|---|---|---|---|---|---|---|---|");
  L.push(row("All categories", s.overall), ...Object.entries(s.byCategory).map(([c, r]) => row(c, r)), "");
  L.push(`F1 overall: ${s.overall.f1 === null ? "n/a" : s.overall.f1.toFixed(2)}. AUC of score = 1 - P(none): ${s.auc === null ? "n/a" : s.auc.toFixed(2)} (0.5 is chance, 1.0 is perfect separation).`, "");
  L.push("## Region level, any category", "", "| Slice | TP | FP | FN | TN | Precision | Recall | False positive rate |", "|---|---|---|---|---|---|---|---|", row("Region has a defect and any category flagged it", s.regionDetection), "");
  L.push("## Files with at least one flag", "", `- Buggy files: ${iv(s.filesFlagged.buggy)}`, `- Fixed twins: ${iv(s.filesFlagged.fixed)}`, `- Clean controls: ${iv(s.filesFlagged.clean)}`, "");
  L.push("## Matched pairs (buggy caught in its category AND fixed twin left unflagged)", "", `${s.pairs.discriminated} of ${s.pairs.total} pairs discriminated; buggy version caught in ${s.pairs.buggyCaught}; fixed twin completely unflagged in ${s.pairs.fixedClean}.`, "");
  L.push("| Pair | Buggy caught | Fixed twin unflagged | Fixed unflagged in the defect's category |", "|---|---|---|---|", ...s.pairs.results.map((r) => `| ${r.pair} | ${r.buggyCaught ? "yes" : "NO"} | ${r.fixedClean ? "yes" : "NO"} | ${r.fixedCleanInCategory ? "yes" : "NO"} |`), "");
  L.push("## Threshold sweep (flag when 1 - P(none) >= t, ignoring the choice)", "", "| t | TP | FP | FN | TN | Precision | Recall | False positive rate |", "|---|---|---|---|---|---|---|---|", ...s.thresholds.map((t) => row(String(t.threshold), t.rates)), "");
  L.push("## Severity of flagged questions", "", "| Ground truth | Severity | Count |", "|---|---|---|", ...s.severity.map((x) => `| ${x.truth} | ${x.severity} | ${x.count} |`), "");
  const list = (o: Observation) => `- ${o.caseId} lines ${o.region.start}-${o.region.end} ${o.category}: ${o.choice}, P(none)=${o.pNone.toFixed(2)}`;
  L.push(`## False positives (${s.falsePositives.length})`, "", ...s.falsePositives.map(list), "", `## Missed defects (${s.misses.length})`, "", ...s.misses.map(list), "");
  return L.join("\n");
}
