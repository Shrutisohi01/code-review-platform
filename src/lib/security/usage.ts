import { db } from "@/lib/db";
import type { ClaudeQuota } from "@/lib/review/service";

/**
 * Shared (database-backed) rate limits and quotas. Counters are rows in UsageEvent, so every server
 * instance sees the same numbers. Limits are checked then recorded; concurrent requests can overshoot
 * a daily cap by at most the number of requests in flight.
 */

export class QuotaExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuotaExceededError";
  }
}

export interface UsageLimits {
  dailyReviewsPerUser: number;
  dailyClaudePerUser: number;
  dailyClaudeGlobal: number;
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v?.trim() && Number.isFinite(n) && n >= 0 ? n : d;
};

export function loadUsageLimits(env: Record<string, string | undefined> = process.env): UsageLimits {
  return {
    dailyReviewsPerUser: num(env.REVIEW_DAILY_USER_REVIEW_CAP, 100),
    dailyClaudePerUser: num(env.REVIEW_DAILY_USER_CLAUDE_CAP, 50),
    dailyClaudeGlobal: num(env.REVIEW_DAILY_CLAUDE_REQUEST_CAP, 200),
  };
}

const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export async function recordUsage(userId: string, kind: string, amount = 1): Promise<void> {
  if (amount <= 0) return;
  await db().usageEvent.create({ data: { userId, kind, amount } });
}

/**
 * Sliding-window rate limit. The hit is recorded first and then counted, so simultaneous requests
 * count each other. Returns true when the caller is over the limit.
 */
export async function rateLimitedDb(userId: string, kind: string, max: number, windowMs = 60_000, now = new Date()): Promise<boolean> {
  await recordUsage(userId, kind);
  const { _sum } = await db().usageEvent.aggregate({
    where: { userId, kind, createdAt: { gt: new Date(now.getTime() - windowMs) } },
    _sum: { amount: true },
  });
  // Old rows are only needed for the daily totals; trim opportunistically.
  if (Math.random() < 0.02) await db().usageEvent.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 3 * 86_400_000) } } }).catch(() => undefined);
  return (_sum.amount ?? 0) > max;
}

async function usedToday(kind: string, userId: string | null, now: Date): Promise<number> {
  const { _sum } = await db().usageEvent.aggregate({
    where: { kind, createdAt: { gte: startOfUtcDay(now) }, ...(userId ? { userId } : {}) },
    _sum: { amount: true },
  });
  return _sum.amount ?? 0;
}

/** Throws QuotaExceededError when the user has used their daily allowance of real review runs. */
export async function assertReviewQuota(userId: string, limits: UsageLimits, now = new Date()): Promise<void> {
  if ((await usedToday("review", userId, now)) >= limits.dailyReviewsPerUser) {
    throw new QuotaExceededError(`Daily review limit reached (${limits.dailyReviewsPerUser} per day). It resets at 00:00 UTC.`);
  }
}

/** Claude request allowance: the smaller of what the user and the whole server have left today. */
export function claudeQuotaFor(userId: string, limits: UsageLimits, now = () => new Date()): ClaudeQuota {
  return {
    async remaining() {
      const [mine, all] = await Promise.all([usedToday("claude_request", userId, now()), usedToday("claude_request", null, now())]);
      return Math.max(0, Math.min(limits.dailyClaudePerUser - mine, limits.dailyClaudeGlobal - all));
    },
    record: (requests) => recordUsage(userId, "claude_request", requests),
  };
}
