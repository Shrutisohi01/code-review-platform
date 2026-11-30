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

/** Markers and disclosure that every posted comment carries, including user-edited ones. */
function footer(f: Finding, reviewId: string): string[] {
  return [
    "",
    `_Automated review finding${f.providers.includes("claude") ? " (JEV + Claude)" : " (JEV classification only)"}; may be wrong. Please verify before acting._`,
    `<!-- jev-review:${reviewId}:${f.id} -->`,
  ];
}

export const MAX_EDIT_LENGTH = 2000;

/** The user's own wording replaces the generated text; the disclosure and marker are always kept. */
export function editedBody(text: string, f: Finding, reviewId: string): string {
  return [plain(text).slice(0, MAX_EDIT_LENGTH), ...footer(f, reviewId)].join("\n");
}

export function commentBody(f: Finding, reviewId: string): string {
  const lines = [
    `**${plain(f.title)}** (${f.severity} ${f.category})`,
    "",
    plain(f.description),
  ];
  if (f.suggested_fix) lines.push("", `Suggested fix: ${plain(f.suggested_fix)}`);
  lines.push(...footer(f, reviewId));
  const body = lines.join("\n");
  return body.length > MAX_COMMENT_BODY ? `${body.slice(0, MAX_COMMENT_BODY - 20)}\n…` : body;
}

export function buildDraft(opts: {
  repo: string;
  pr: number;
  headSha: string;
  reviewId: string;
  findings: Finding[];
  diff: string;
}): Draft {
  const lines = commentableLines(opts.diff);
  const comments: DraftComment[] = [];
  const ineligible: IneligibleFinding[] = [];
  for (const f of opts.findings) {
    const no = (reason: string) => ineligible.push({ findingId: f.id, title: f.title, reason });
    if (f.claude_verdict === "rejected") { no("Claude rejected this finding"); continue; }
    if (f.location_precision === "uncertain") { no("its location could not be verified"); continue; }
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
