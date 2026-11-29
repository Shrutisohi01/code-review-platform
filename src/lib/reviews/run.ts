import { NextResponse } from "next/server";
import { performReview, safeError } from "@/lib/review/service";
import type { ReviewResult } from "@/lib/review/types";
import { assertReviewQuota, claudeQuotaFor, loadUsageLimits, QuotaExceededError, recordUsage } from "@/lib/security/usage";
import type { ReviewInput } from "@/lib/validation/review-input";
import { runDeduped, SubmissionBlockedError, submissionKey } from "./dedupe";
import { purgeExpiredReviews, saveReview, type GithubRef } from "./store";

export interface RunOptions {
  github?: GithubRef;
  /** Files the review could not cover (PR reviews drop unsupported or oversized files). */
  notReviewed?: string[];
}

/**
 * Quota, duplicate protection, the review itself, and saving it for the owner. A replayed (cached)
 * identical submission costs nothing and does not use quota. For PR reviews the head commit is part of
 * the identity, so a new commit is reviewed again.
 */
export async function executeReview(userId: string, input: ReviewInput, opts: RunOptions = {}): Promise<ReviewResult> {
  const hash = submissionKey(`user:${userId}`, opts.github ? { input, github: opts.github } : input);
  const replayTtlMs = Number(process.env.REVIEW_DEDUPE_TTL_SEC ?? 600) * 1000;
  return runDeduped(
    userId,
    hash,
    async () => {
      const limits = loadUsageLimits();
      await assertReviewQuota(userId, limits);
      await recordUsage(userId, "review");
      let r = await performReview(input, { quota: claudeQuotaFor(userId, limits) });
      if (opts.notReviewed?.length) {
        // Part of the PR was not reviewed: never present it as complete, and never as a pass.
        r = {
          ...r,
          status: "incomplete",
          overall_assessment: null,
          limitations: [...r.limitations, `Not reviewed: ${opts.notReviewed.join("; ")}.`],
        };
      }
      const review_id = await saveReview(userId, input, r, hash, opts.github).catch(() => null);
      // Retention limit (REVIEW_RETENTION_DAYS, off by default). Opportunistic: about 1 save in 20.
      if (Math.random() < 0.05) await purgeExpiredReviews(Number(process.env.REVIEW_RETENTION_DAYS ?? 0)).catch(() => undefined);
      return { ...r, review_id };
    },
    { replayTtlMs },
  );
}

/** Maps anything a review can throw to a safe HTTP response (no provider text, no code). */
export function reviewErrorResponse(e: unknown): NextResponse {
  if (e instanceof SubmissionBlockedError) return NextResponse.json({ error: e.message }, { status: 409 });
  if (e instanceof QuotaExceededError) return NextResponse.json({ error: e.message }, { status: 429 });
  if (e instanceof Error && e.message.startsWith("No unified diff")) return NextResponse.json({ error: e.message }, { status: 422 });
  const { status, message } = safeError(e);
  return NextResponse.json({ error: message }, { status });
}
