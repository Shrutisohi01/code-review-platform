import { db } from "@/lib/db";
import type { ReviewInput } from "@/lib/validation/review-input";
import { reviewResult, type ReviewResult } from "@/lib/review/types";

/**
 * Every function takes the owner's user id and filters on it, so a review can only be read,
 * changed or deleted by the user who created it. Callers must pass the id from the session.
 */

const sourceOf = (input: ReviewInput) => (input.mode === "diff" ? input.diff : input.code);

export interface GithubRef {
  repo: string;
  pr: number;
  headSha: string;
  baseSha: string;
}

export async function saveReview(userId: string, input: ReviewInput, result: ReviewResult, inputHash?: string, github?: GithubRef): Promise<string> {
  const source = sourceOf(input);
  const row = await db().review.create({
    data: {
      userId,
      inputHash,
      githubRepo: github?.repo,
      githubPr: github?.pr,
      headSha: github?.headSha,
      baseSha: github?.baseSha,
      mode: input.mode,
      analysis: input.analysis,
      focus: input.focus,
      filename: input.mode === "diff" ? null : input.filename,
      inputBytes: new TextEncoder().encode(source).length,
      source,
      status: result.status,
      provider: result.provider,
      assessment: result.overall_assessment,
      findingCount: result.findings.length,
      result: result as object,
    },
    select: { id: true },
  });
  return row.id;
}

export interface ReviewListItem {
  id: string;
  createdAt: Date;
  mode: string;
  analysis: string;
  focus: string;
  filename: string | null;
  status: string;
  provider: string;
  assessment: string | null;
  findingCount: number;
  githubRepo: string | null;
  githubPr: number | null;
  headSha: string | null;
}

export async function listReviews(userId: string, opts: { q?: string; take?: number } = {}): Promise<ReviewListItem[]> {
  const q = opts.q?.trim();
  return db().review.findMany({
    where: { userId, ...(q ? { filename: { contains: q, mode: "insensitive" as const } } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(opts.take ?? 50, 100),
    select: { id: true, createdAt: true, mode: true, analysis: true, focus: true, filename: true, status: true, provider: true, assessment: true, findingCount: true, githubRepo: true, githubPr: true, headSha: true },
  });
}

export async function getReview(userId: string, id: string) {
  const row = await db().review.findFirst({ where: { id, userId }, include: { findings: true } });
  if (!row) return null;
  const parsed = reviewResult.safeParse(row.result);
  if (!parsed.success) return null;
  const states: Record<string, "RESOLVED" | "IGNORED"> = {};
  for (const f of row.findings) states[f.findingId] = f.status;
  return { id: row.id, createdAt: row.createdAt, github: row.githubRepo ? { repo: row.githubRepo, pr: row.githubPr, headSha: row.headSha } : null, result: { ...parsed.data, review_id: row.id }, states };
}

export async function deleteReview(userId: string, id: string): Promise<boolean> {
  const { count } = await db().review.deleteMany({ where: { id, userId } });
  return count > 0;
}

/** status null clears the state. Returns false when the review is not the caller's. */
export async function setFindingStatus(userId: string, reviewId: string, findingId: string, status: "RESOLVED" | "IGNORED" | null): Promise<boolean> {
  const owned = await db().review.findFirst({ where: { id: reviewId, userId }, select: { id: true } });
  if (!owned) return false;
  if (status === null) {
    await db().findingState.deleteMany({ where: { reviewId, findingId } });
  } else {
    await db().findingState.upsert({
      where: { reviewId_findingId: { reviewId, findingId } },
      create: { reviewId, findingId, status },
      update: { status },
    });
  }
  return true;
}

/**
 * Permanently deletes the user and, through database cascades, their sign-in accounts, sessions,
 * reviews (with stored code), finding states, usage counters and locks.
 */
export async function deleteAccount(userId: string): Promise<boolean> {
  const { count } = await db().user.deleteMany({ where: { id: userId } });
  return count > 0;
}

/** Everything stored about the user, for download. Excludes secrets: no tokens, no session ids. */
export async function exportAccount(userId: string) {
  const [user, installs, reviews] = await Promise.all([
    db().user.findUnique({ where: { id: userId }, select: { name: true, email: true, image: true, createdAt: true } }),
    db().githubInstallation.findMany({ where: { userId }, select: { accountLogin: true, accountType: true, createdAt: true } }),
    db().review.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, include: { findings: true } }),
  ]);
  if (!user) return null;
  return {
    exportedAt: new Date().toISOString(),
    user,
    githubConnections: installs,
    reviews: reviews.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      mode: r.mode,
      analysis: r.analysis,
      focus: r.focus,
      filename: r.filename,
      github: r.githubRepo ? { repo: r.githubRepo, pullRequest: r.githubPr, headSha: r.headSha, baseSha: r.baseSha } : null,
      submittedCode: r.source,
      result: r.result,
      findingStates: Object.fromEntries(r.findings.map((f) => [f.findingId, f.status])),
    })),
  };
}

/**
 * Deletes reviews older than `days` for all users (retention limit). Disabled when days <= 0.
 * Runs opportunistically after saves, so it is best effort and not a guarantee of timely deletion.
 */
export async function purgeExpiredReviews(days: number, now = new Date()): Promise<number> {
  if (!(days > 0)) return 0;
  const { count } = await db().review.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - days * 86_400_000) } } });
  return count;
}
