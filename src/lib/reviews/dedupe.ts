import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { reviewResult, type ReviewResult } from "@/lib/review/types";

/**
 * Durable duplicate-submission protection, shared by every server instance.
 *  - A finished identical submission by the same user is replayed from its stored review (no provider call).
 *  - Only one identical submission runs at a time (ReviewLock).
 *  - After an outcome-unknown failure (timeout, dropped connection) an identical resubmission is blocked
 *    for a short time, because the first request may still have been billed.
 * Locks expire, so a crashed instance cannot block a submission forever. Replays need the stored review,
 * so a review the user deleted, or one that failed to save, is simply run again.
 */

/** Identity of a submission: the same user sending the same payload always gets the same key. */
export function submissionKey(principal: string, payload: unknown): string {
  return createHash("sha256").update(principal).update("\0").update(JSON.stringify(payload)).digest("hex");
}

export class SubmissionBlockedError extends Error {
  constructor(public readonly reason: "running" | "uncertain") {
    super(
      reason === "running"
        ? "This exact review is already running. Wait for it to finish."
        : "The previous attempt at this review may still have been processed. Wait a minute before resubmitting.",
    );
    this.name = "SubmissionBlockedError";
  }
}

export interface DedupeOptions {
  /** How long a finished review can be replayed. */
  replayTtlMs: number;
  /** How long a running lock is held before it is considered abandoned. */
  runningLockMs?: number;
  /** How long an identical submission stays blocked after an outcome-unknown failure. */
  uncertainBlockMs?: number;
}

type Run = () => Promise<ReviewResult>;

async function replay(userId: string, hash: string, ttlMs: number, now: Date): Promise<ReviewResult | null> {
  if (ttlMs <= 0) return null;
  const row = await db().review.findFirst({
    where: { userId, inputHash: hash, createdAt: { gt: new Date(now.getTime() - ttlMs) } },
    orderBy: { createdAt: "desc" },
    select: { id: true, result: true },
  });
  const parsed = row ? reviewResult.safeParse(row.result) : null;
  return row && parsed?.success ? { ...parsed.data, review_id: row.id, cached: true } : null;
}

/** Claims the lock for this submission, or throws SubmissionBlockedError. */
async function claim(userId: string, hash: string, opts: Required<DedupeOptions>, now: Date): Promise<void> {
  const data = { userId, hash, state: "running", expiresAt: new Date(now.getTime() + opts.runningLockMs) };
  try {
    await db().reviewLock.create({ data });
    return;
  } catch (e) {
    const existing = await db().reviewLock.findUnique({ where: { userId_hash: { userId, hash } } });
    if (!existing) throw e; // not a unique violation: a real database error
    if (existing.expiresAt > now) throw new SubmissionBlockedError(existing.state === "uncertain" ? "uncertain" : "running");
  }
  // The old lock has expired: take it over, but only if nobody else did first.
  const taken = await db().reviewLock.updateMany({
    where: { userId, hash, expiresAt: { lte: now } },
    data: { state: "running", expiresAt: data.expiresAt },
  });
  if (taken.count === 0) throw new SubmissionBlockedError("running");
}

export async function runDeduped(userId: string, hash: string, run: Run, options: DedupeOptions, now = () => new Date()): Promise<ReviewResult> {
  const opts = { runningLockMs: 150_000, uncertainBlockMs: 60_000, ...options };

  const hit = await replay(userId, hash, opts.replayTtlMs, now());
  if (hit) return hit;

  await claim(userId, hash, opts, now());
  try {
    // Another instance may have finished between the check above and taking the lock.
    const late = await replay(userId, hash, opts.replayTtlMs, now());
    if (late) {
      await db().reviewLock.deleteMany({ where: { userId, hash } });
      return late;
    }
    const result = await run();
    await db().reviewLock.deleteMany({ where: { userId, hash } });
    return result;
  } catch (e) {
    if ((e as { outcomeUncertain?: boolean })?.outcomeUncertain) {
      await db()
        .reviewLock.updateMany({ where: { userId, hash }, data: { state: "uncertain", expiresAt: new Date(now().getTime() + opts.uncertainBlockMs) } })
        .catch(() => undefined);
    } else {
      await db().reviewLock.deleteMany({ where: { userId, hash } }).catch(() => undefined);
    }
    throw e;
  }
}
