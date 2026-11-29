import { describe, expect, it } from "vitest";
import { parseCase, parseDataset } from "../eval/loader";
import { DATASET } from "../eval/dataset";
import { auc, buildObservations, confusion, isFlagged, rates, renderReport, summarize, truthFor, wilson, type Observation } from "../eval/score";

describe("dataset markers", () => {
  it("strips markers without changing line numbers and records defect lines", () => {
    const c = parseCase({ id: "x", role: "buggy", path: "a.ts", code: "\nconst a = 1;\nconst b = a + c; §§bug\nconst d = 2; §§bug\nreturn d;\n" });
    expect(c.code).toBe("const a = 1;\nconst b = a + c;\nconst d = 2;\nreturn d;");
    expect(c.defects).toEqual([{ category: "bug", also: [], startLine: 2, endLine: 3 }]);
  });

  it("accepts an also-acceptable category and rejects bad labels", () => {
    expect(parseCase({ id: "x", role: "buggy", path: "a.ts", code: "x §§security|bug" }).defects[0]).toMatchObject({ category: "security", also: ["bug"] });
    expect(() => parseCase({ id: "x", role: "buggy", path: "a.ts", code: "x §§nonsense" })).toThrow(/unknown category/);
    expect(() => parseCase({ id: "x", role: "fixed", path: "a.ts", code: "x §§bug" })).toThrow(/only buggy/);
    expect(() => parseCase({ id: "x", role: "buggy", path: "a.ts", code: "x" })).toThrow(/at least one marker/);
  });

  it("requires pairs to be one buggy and one fixed case and ids to be unique", () => {
    const buggy = { id: "a", pair: "p", role: "buggy" as const, path: "a.ts", code: "x §§bug" };
    expect(() => parseDataset([buggy])).toThrow(/pair p/);
    expect(() => parseDataset([buggy, buggy])).toThrow(/duplicate/);
  });

  it("the shipped dataset is well formed: no markers leak, every defect is on a real line", () => {
    expect(DATASET.length).toBeGreaterThanOrEqual(30);
    for (const c of DATASET) {
      expect(c.code).not.toContain("§§");
      const n = c.code.split("\n").length;
      for (const d of c.defects) expect(d.endLine).toBeLessThanOrEqual(n);
    }
    expect(new Set(DATASET.map((c) => c.role))).toEqual(new Set(["buggy", "fixed", "clean"]));
  });
});

describe("flag rule and ground truth", () => {
  it("matches the app's rule", () => {
    expect(isFlagged("none", 0.1)).toBe(false);
    expect(isFlagged("high", 0.5)).toBe(false);
    expect(isFlagged("high", 0.49)).toBe(true);
    expect(isFlagged("weird", 0.1)).toBe(false);
  });

  const c = parseCase({ id: "x", role: "buggy", path: "a.ts", code: Array.from({ length: 45 }, (_, i) => (i === 24 ? "bad(); §§security|bug" : "ok();")).join("\n") });
  it("is positive only for the labelled category in an overlapping region", () => {
    expect(truthFor(c, { start: 21, end: 40 }, "security")).toBe("positive");
    expect(truthFor(c, { start: 1, end: 20 }, "security")).toBe("negative");
    expect(truthFor(c, { start: 41, end: 45 }, "security")).toBe("negative");
  });
  it("ignores the also-acceptable category and counts the rest as negatives", () => {
    expect(truthFor(c, { start: 21, end: 40 }, "bug")).toBe("ignored");
    expect(truthFor(c, { start: 21, end: 40 }, "performance")).toBe("negative");
  });
});

describe("statistics", () => {
  it("wilson interval is sane and handles zero", () => {
    expect(wilson(0, 0).value).toBeNull();
    const w = wilson(8, 10);
    expect(w.value).toBeCloseTo(0.8);
    expect(w.low!).toBeLessThan(0.8);
    expect(w.high!).toBeGreaterThan(0.8);
    expect(wilson(10, 10).high).toBe(1);
  });

  const ob = (truth: Observation["truth"], pNone: number, choice = "high", role: Observation["role"] = "buggy"): Observation => ({
    caseId: "c", role, region: { start: 1, end: 20 }, category: "bug", choice: pNone < 0.5 ? choice : "none", pNone, flagged: isFlagged(pNone < 0.5 ? choice : "none", pNone), truth,
  });

  it("counts a confusion matrix and skips ignored questions", () => {
    const obs = [ob("positive", 0.1), ob("positive", 0.9), ob("negative", 0.2), ob("negative", 0.8), ob("ignored", 0.1)];
    expect(confusion(obs)).toEqual({ tp: 1, fn: 1, fp: 1, tn: 1 });
    const r = rates(confusion(obs));
    expect(r.precision.value).toBe(0.5);
    expect(r.recall.value).toBe(0.5);
    expect(r.fpr.value).toBe(0.5);
    expect(r.f1).toBeCloseTo(0.5);
  });

  it("AUC is 1 for perfect separation, 0.5 for chance, null without both classes", () => {
    expect(auc([ob("positive", 0.1), ob("negative", 0.9)])).toBe(1);
    expect(auc([ob("positive", 0.5), ob("negative", 0.5)])).toBe(0.5);
    expect(auc([ob("positive", 0.1)])).toBeNull();
    expect(auc([ob("positive", 0.9), ob("negative", 0.1)])).toBe(0);
  });

  it("builds observations from raw answers and skips unanswered questions", () => {
    const answers = { r0_bug: { choice: "high", probabilities: { none: 0.1, high: 0.9 } }, r0_security: { choice: "none", probabilities: { none: 0.95 } } };
    const bug = parseCase({ id: "b", role: "buggy", path: "a.ts", code: "x(); §§bug" });
    const obs = buildObservations(bug, [{ start: 1, end: 20 }], ["bug", "security", "performance"], answers);
    expect(obs.map((o) => [o.category, o.flagged, o.truth])).toEqual([["bug", true, "positive"], ["security", false, "negative"]]);
  });
});

describe("summary and report", () => {
  const mk = (caseId: string, role: Observation["role"], pair: string | undefined, category: Observation["category"], pNone: number, truth: Observation["truth"]): Observation => {
    const choice = pNone < 0.5 ? "high" : "none";
    return { caseId, role, pair, region: { start: 1, end: 20 }, category, choice, pNone, flagged: isFlagged(choice, pNone), truth };
  };
  const obs = [
    // pair p1: caught, twin clean
    mk("p1-b", "buggy", "p1", "security", 0.05, "positive"), mk("p1-b", "buggy", "p1", "bug", 0.9, "negative"),
    mk("p1-f", "fixed", "p1", "security", 0.9, "negative"), mk("p1-f", "fixed", "p1", "bug", 0.9, "negative"),
    // pair p2: missed, and the twin is flagged
    mk("p2-b", "buggy", "p2", "bug", 0.8, "positive"),
    mk("p2-f", "fixed", "p2", "bug", 0.2, "negative"),
    // clean control with one false alarm
    mk("c1", "clean", undefined, "performance", 0.3, "negative"),
  ];
  const s = summarize(obs);

  it("computes question-level and per-category rates", () => {
    expect(s.overall.counts).toEqual({ tp: 1, fn: 1, fp: 2, tn: 3 });
    expect(s.byCategory.security!.counts).toEqual({ tp: 1, fn: 0, fp: 0, tn: 1 });
    expect(s.byCategory.bug!.counts).toEqual({ tp: 0, fn: 1, fp: 1, tn: 2 });
  });

  it("scores pairs on catching the defect and leaving the twin alone", () => {
    expect(s.pairs).toMatchObject({ total: 2, discriminated: 1, buggyCaught: 1, fixedClean: 1 });
    expect(s.pairs.results.find((r) => r.pair === "p2")).toMatchObject({ buggyCaught: false, fixedClean: false });
  });

  it("reports files flagged by role and lists false positives and misses", () => {
    expect(s.filesFlagged.clean.value).toBe(1);
    expect(s.filesFlagged.fixed.value).toBe(0.5);
    expect(s.falsePositives.map((o) => o.caseId).sort()).toEqual(["c1", "p2-f"]);
    expect(s.misses.map((o) => o.caseId)).toEqual(["p2-b"]);
  });

  it("sweeps thresholds: a higher bar flags less", () => {
    const flags = s.thresholds.map((t) => t.rates.counts.tp + t.rates.counts.fp);
    expect([...flags].sort((a, b) => b - a)).toEqual(flags);
  });

  it("renders a report that states the rule, the incomplete files and the pairs", () => {
    const md = renderReport(s, { model: "m", startedAt: "t", cases: 7, requests: 8, creditsCharged: 12, inputTokens: 3400, failedCases: ["x"] });
    expect(md).toContain("P(none) < 0.5");
    expect(md).toContain("Incomplete: 1 file(s) failed");
    expect(md).toContain("1 of 2 pairs discriminated");
    expect(md).toContain("12 credits");
  });
});
