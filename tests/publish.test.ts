import { describe, expect, it } from "vitest";
import { buildDraft, checkFresh, commentableLines, fingerprint, reviewPayload } from "@/lib/github/publish";
import type { Finding } from "@/lib/review/types";

const diff = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@",
  " one",
  "+two",
  "+three",
  " four",
  "@@ -20,2 +21,2 @@",
  "-old",
  "+new",
  " tail",
  "",
].join("\n");

const f = (o: Partial<Finding> = {}): Finding => ({
  id: "f1", title: "Hardcoded <secret> @bob", severity: "high", category: "security", file_path: "src/a.ts",
  start_line: 2, end_line: 3, description: "desc @team", impact: null, suggested_fix: "use env", suggested_code: null,
  confidence: 0.9, providers: ["jev", "claude"], origin: "jev_enhanced", claude_verdict: "validated", evidence: "line 2 concatenates input", uncertainty: null,
  claude_confidence: "high", location_precision: "region", jev_severity: null, ...o,
});
const base = { repo: "me/app", pr: 3, headSha: "h1", reviewId: "r1", diff, analysisMode: "standard" as const };

describe("commentableLines", () => {
  it("lists new-side lines in hunks, not deleted lines or gaps", () => {
    const s = commentableLines(diff).get("src/a.ts")!;
    expect([...s].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 21, 22]);
  });
});

describe("buildDraft", () => {
  it("makes a multi-line comment when the whole range is in the diff", () => {
    const d = buildDraft({ ...base, findings: [f()] });
    expect(d.comments[0]).toMatchObject({ path: "src/a.ts", line: 3, startLine: 2 });
  });
  it("falls back to a single line when the range spans a gap", () => {
    const d = buildDraft({ ...base, findings: [f({ start_line: 4, end_line: 21 })] });
    expect(d.comments[0]).toMatchObject({ line: 21, startLine: null });
  });
  it("rejects lines outside the diff, unknown files, rejected and unverified findings", () => {
    const d = buildDraft({ ...base, findings: [
      f({ id: "a", end_line: 10, start_line: 10 }),
      f({ id: "b", file_path: "src/zzz.ts" }),
      f({ id: "c", claude_verdict: "rejected" }),
      f({ id: "d", location_precision: "uncertain" }),
      f({ id: "e", claude_verdict: "unresolved" }),
      f({ id: "g", evidence: null }),
    ] });
    expect(d.comments).toHaveLength(0);
    expect(d.ineligible.map((i) => i.findingId)).toEqual(["a", "b", "c", "d", "e", "g"]);
  });
  it("never posts JEV-only findings, even inside a Claude review", () => {
    const d = buildDraft({ ...base, findings: [f({ id: "j", providers: ["jev"], origin: "jev_only", claude_verdict: null, evidence: null })] });
    expect(d.comments).toHaveLength(0);
    expect(d.ineligible[0]!.reason).toContain("JEV-only");
  });
  it("posts nothing at all from a JEV-only review", () => {
    const d = buildDraft({ ...base, analysisMode: "jev_only", findings: [f()] });
    expect(d.comments).toHaveLength(0);
    expect(d.ineligible[0]!.reason).toContain("Standard or Thorough");
  });
  it("accepts a Claude-only finding and uses Claude's evidence, impact and caveat", () => {
    const d = buildDraft({ ...base, findings: [f({ origin: "claude_independent", claude_verdict: null, impact: "data leak", uncertainty: "maybe sanitised upstream" })] });
    const b = d.comments[0]!.body;
    expect(b).toContain("Evidence: line 2 concatenates input");
    expect(b).toContain("Impact: data leak");
    expect(b).toContain("Caveat: maybe sanitised upstream");
    expect(b).toContain("found by Claude");
  });
  it("neutralises mentions and html and marks the comment as automated", () => {
    const b = buildDraft({ ...base, findings: [f()] }).comments[0]!.body;
    expect(b).not.toMatch(/@(bob|team)/);
    expect(b).not.toContain("<secret>");
    expect(b).toContain("Automated review finding");
    expect(b).toContain("<!-- jev-review:r1:f1 -->");
  });
  it("fingerprints change with the commit, line and finding", () => {
    const a = fingerprint("me/app", 3, "h1", "p", 3, "f1");
    expect(a).toBe(fingerprint("me/app", 3, "h1", "p", 3, "f1"));
    expect(a).not.toBe(fingerprint("me/app", 3, "h2", "p", 3, "f1"));
    expect(a).not.toBe(fingerprint("me/app", 3, "h1", "p", 4, "f1"));
  });
});

describe("checkFresh", () => {
  it("accepts only the exact reviewed commit on an open PR", () => {
    expect(checkFresh("h1", "h1", "open")).toEqual({ ok: true });
    expect(checkFresh("h1", "h2", "open")).toMatchObject({ ok: false });
    expect(checkFresh("h1", "h1", "closed")).toMatchObject({ ok: false });
    expect(checkFresh(null, "h1", "open")).toMatchObject({ ok: false });
  });
});

describe("reviewPayload", () => {
  it("only ever uses COMMENT and pins the commit", () => {
    const d = buildDraft({ ...base, findings: [f()] });
    const p = reviewPayload("h1", d.comments);
    expect(p.event).toBe("COMMENT");
    expect(p.commit_id).toBe("h1");
    expect(p.comments[0]).toMatchObject({ side: "RIGHT", line: 3, start_line: 2, start_side: "RIGHT" });
  });
});
