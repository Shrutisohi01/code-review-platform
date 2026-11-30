import { createHash } from "node:crypto";
import { parseUnifiedDiff } from "@/lib/review/diff";
import type { Finding } from "@/lib/review/types";

/**
 * Phase 5 core (pure, no network): decides which findings may become inline PR comments and what
 * the comments would say. Nothing here posts anything; posting is a separate, user-approved step.
 */

export const MAX_COMMENTS_PER_PUBLICATION = 20;
export const MAX_COMMENT_BODY = 4000;


export interface DraftComment {
  findingId: string;
  path: string;
  /** Last line of the range, new-file (RIGHT side) numbering. */
  line: number;
  /** Set only for multi-line ranges where every line is inside the diff. */
  startLine: number | null;
  body: string;
  /** Stable id of "this finding, at this place, on this commit". Used for duplicate protection. */
  fingerprint: string;
}

export interface IneligibleFinding {
  findingId: string;
  title: string;
  reason: string;
}

export interface Draft {
  comments: DraftComment[];
  ineligible: IneligibleFinding[];
}

/** Lines GitHub accepts inline comments on, per file: new-side lines that appear in a hunk. */
export function commentableLines(diff: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const f of parseUnifiedDiff(diff)) {
    if (!f.newPath || f.binary) continue;
    const set = out.get(f.newPath) ?? new Set<number>();
    for (const h of f.hunks) for (const l of h.lines) if (l.newLine !== null) set.add(l.newLine);
    out.set(f.newPath, set);
  }
  return out;
}

export function fingerprint(repo: string, pr: number, headSha: string, path: string, line: number, findingId: string): string {
  return createHash("sha256").update(JSON.stringify([repo, pr, headSha, path, line, findingId])).digest("hex");
}

/** Escapes text so a finding can never inject mentions, HTML or markdown structure into a PR. */
function plain(s: string): string {
  return s
    .replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;"))
    .replace(/@/g, "@​") // zero-width space: no accidental @mentions that notify people
    .replace(/\r/g, "")
    .trim();
}

/** The disclosure and hidden marker every posted comment carries. */
function footer(f: Finding, reviewId: string): string[] {
  return [
    "",
    `_Automated review finding (${f.origin === "claude_independent" ? "found by Claude" : "JEV candidate checked by Claude"}); may be wrong. Please verify before acting._`,
    `<!-- jev-review:${reviewId}:${f.id} -->`,
  ];
}

/**
 * Comments are built only from what Claude established: its evidence, impact and fix. JEV-only findings carry
 * a classification and no explanation, so they never reach this function (see whyNotPostable).
 */
export function commentBody(f: Finding, reviewId: string): string {
  const lines = [`**${plain(f.title)}** (${f.severity} ${f.category})`, "", plain(f.description)];
  if (f.evidence) lines.push("", `Evidence: ${plain(f.evidence)}`);
  if (f.impact) lines.push("", `Impact: ${plain(f.impact)}`);
  if (f.suggested_fix) lines.push("", `Suggested fix: ${plain(f.suggested_fix)}`);
  if (f.uncertainty) lines.push("", `Caveat: ${plain(f.uncertainty)}`);
  lines.push(...footer(f, reviewId));
  const body = lines.join("\n");
  return body.length > MAX_COMMENT_BODY ? `${body.slice(0, MAX_COMMENT_BODY - 20)}\n…` : body;
}

/** Null when the finding may be posted; otherwise the reason it may not. Only Claude-assessed findings qualify. */
export function whyNotPostable(f: Finding): string | null {
  if (!f.providers.includes("claude")) return "JEV-only finding: it has a classification but no explanation, so it is not posted";
  if (f.claude_verdict === "rejected") return "Claude rejected this finding";
  if (f.claude_verdict === "unresolved") return "Claude could not confirm this finding";
  if (!f.evidence) return "Claude gave no code evidence for this finding";
  if (f.location_precision === "uncertain") return "its location could not be verified";
  return null;
}

export function buildDraft(opts: {
  repo: string;
  pr: number;
  headSha: string;
  reviewId: string;
  findings: Finding[];
  diff: string;
  analysisMode: "jev_only" | "standard" | "thorough";
}): Draft {
  const lines = commentableLines(opts.diff);
  const comments: DraftComment[] = [];
  const ineligible: IneligibleFinding[] = [];
  for (const f of opts.findings) {
    const no = (reason: string) => ineligible.push({ findingId: f.id, title: f.title, reason });
    if (opts.analysisMode === "jev_only") { no("this review used JEV only; publishing needs a Standard or Thorough (Claude) review"); continue; }
    const why = whyNotPostable(f);
    if (why) { no(why); continue; }
    const set = lines.get(f.file_path);
    if (!set) { no("file is not part of the reviewed diff"); continue; }
    const end = f.end_line;
    if (!set.has(end)) { no(`line ${end} is not inside a changed hunk, so GitHub would reject it`); continue; }
    let start: number | null = null;
    if (f.start_line < end) {
      let contiguous = true;
      for (let n = f.start_line; n <= end; n++) if (!set.has(n)) { contiguous = false; break; }
      if (contiguous) start = f.start_line; // otherwise fall back to a single-line comment on the last line
    }
    comments.push({
      findingId: f.id,
      path: f.file_path,
      line: end,
      startLine: start,
      body: commentBody(f, opts.reviewId),
      fingerprint: fingerprint(opts.repo, opts.pr, opts.headSha, f.file_path, end, f.id),
    });
  }
  return { comments, ineligible };
}

export type StaleCheck = { ok: true } | { ok: false; reason: string };

/** A review may be published only against the exact commit it analysed. */
export function checkFresh(reviewedHeadSha: string | null, currentHeadSha: string, state: string): StaleCheck {
  if (!reviewedHeadSha) return { ok: false, reason: "this review is not tied to a pull request commit" };
  if (state !== "open") return { ok: false, reason: `the pull request is ${state}` };
  if (reviewedHeadSha !== currentHeadSha)
    return { ok: false, reason: `the PR has new commits (reviewed ${reviewedHeadSha.slice(0, 7)}, now ${currentHeadSha.slice(0, 7)}); run a new review first` };
  return { ok: true };
}

/** Request body for POST /pulls/{n}/reviews. event is COMMENT only: never APPROVE or REQUEST_CHANGES. */
export function reviewPayload(headSha: string, comments: DraftComment[]) {
  return {
    commit_id: headSha,
    event: "COMMENT" as const,
    body: `Automated review: ${comments.length} inline comment${comments.length === 1 ? "" : "s"} posted after manual approval.`,
    comments: comments.map((c) => ({
      path: c.path,
      line: c.line,
      side: "RIGHT" as const,
      ...(c.startLine !== null ? { start_line: c.startLine, start_side: "RIGHT" as const } : {}),
      body: c.body,
    })),
  };
}
