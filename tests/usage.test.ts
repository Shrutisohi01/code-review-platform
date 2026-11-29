import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row { userId: string; kind: string; amount: number; createdAt: Date }
let rows: Row[] = [];

const usageEvent = {
  create: vi.fn(async ({ data }: { data: { userId: string; kind: string; amount: number } }) => {
    rows.push({ ...data, createdAt: new Date() });
  }),
  aggregate: vi.fn(async ({ where }: { where: { userId?: string; kind: string; createdAt: { gt?: Date; gte?: Date } } }) => {
    const sum = rows
      .filter((r) => r.kind === where.kind && (!where.userId || r.userId === where.userId))
      .filter((r) => (where.createdAt.gt ? r.createdAt > where.createdAt.gt : true) && (where.createdAt.gte ? r.createdAt >= where.createdAt.gte : true))
      .reduce((n, r) => n + r.amount, 0);
    return { _sum: { amount: rows.length ? sum : null } };
  }),
  deleteMany: vi.fn(async () => ({ count: 0 })),
};
vi.mock("@/lib/db", () => ({ db: () => ({ usageEvent }) }));

const { assertReviewQuota, claudeQuotaFor, loadUsageLimits, QuotaExceededError, rateLimitedDb, recordUsage } = await import("@/lib/security/usage");

const limits = { dailyReviewsPerUser: 3, dailyClaudePerUser: 5, dailyClaudeGlobal: 8 };

beforeEach(() => {
  rows = [];
  vi.clearAllMocks();
});

describe("shared rate limit", () => {
  it("allows up to max hits per window, then blocks, per user", async () => {
    const results: boolean[] = [];
    for (let i = 0; i < 4; i++) results.push(await rateLimitedDb("u1", "request", 3));
    expect(results).toEqual([false, false, false, true]);
    expect(await rateLimitedDb("u2", "request", 3)).toBe(false);
  });

  it("ignores hits outside the window", async () => {
    rows.push({ userId: "u1", kind: "request", amount: 1, createdAt: new Date(Date.now() - 120_000) });
    expect(await rateLimitedDb("u1", "request", 1)).toBe(false);
  });

  it("keeps separate counters per kind", async () => {
    for (let i = 0; i < 3; i++) await rateLimitedDb("u1", "thorough", 3);
    expect(await rateLimitedDb("u1", "request", 3)).toBe(false);
  });
});

describe("daily review quota", () => {
  it("throws once the user has used the allowance, only for that user", async () => {
    for (let i = 0; i < 3; i++) await recordUsage("u1", "review");
    await expect(assertReviewQuota("u1", limits)).rejects.toBeInstanceOf(QuotaExceededError);
    await expect(assertReviewQuota("u2", limits)).resolves.toBeUndefined();
  });

  it("does not count yesterday", async () => {
    const yesterday = new Date(Date.now() - 36 * 3_600_000);
    for (let i = 0; i < 3; i++) rows.push({ userId: "u1", kind: "review", amount: 1, createdAt: yesterday });
    await expect(assertReviewQuota("u1", limits)).resolves.toBeUndefined();
  });
});

describe("claude request quota", () => {
  it("is the smaller of the user's and the server's remaining allowance", async () => {
    expect(await claudeQuotaFor("u1", limits).remaining()).toBe(5);
    await recordUsage("u2", "claude_request", 6); // others use most of the global cap
    expect(await claudeQuotaFor("u1", limits).remaining()).toBe(2);
    await recordUsage("u1", "claude_request", 2);
    expect(await claudeQuotaFor("u1", limits).remaining()).toBe(0);
  });

  it("records attempted requests and ignores zero", async () => {
    const q = claudeQuotaFor("u1", limits);
    await q.record(0);
    expect(usageEvent.create).not.toHaveBeenCalled();
    await q.record(3);
    expect(rows).toMatchObject([{ userId: "u1", kind: "claude_request", amount: 3 }]);
  });
});

describe("limits from env", () => {
  it("uses defaults and rejects bad values", () => {
    expect(loadUsageLimits({})).toEqual({ dailyReviewsPerUser: 100, dailyClaudePerUser: 50, dailyClaudeGlobal: 200 });
    expect(loadUsageLimits({ REVIEW_DAILY_USER_REVIEW_CAP: "7", REVIEW_DAILY_USER_CLAUDE_CAP: "abc", REVIEW_DAILY_CLAUDE_REQUEST_CAP: "-1" })).toEqual({
      dailyReviewsPerUser: 7,
      dailyClaudePerUser: 50,
      dailyClaudeGlobal: 200,
    });
  });
});
