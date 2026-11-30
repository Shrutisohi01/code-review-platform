import { beforeEach, describe, expect, it, vi } from "vitest";

interface Lock { userId: string; hash: string; state: string; expiresAt: Date }
interface Rev { id: string; userId: string; inputHash: string; createdAt: Date; result: unknown }
let locks: Lock[] = [];
let reviews: Rev[] = [];

const key = (userId: string, hash: string) => `${userId}:${hash}`;
const fakeDb = {
  review: {
    findFirst: vi.fn(async ({ where }: { where: { userId: string; inputHash: string; createdAt: { gt: Date } } }) =>
      reviews.filter((r) => r.userId === where.userId && r.inputHash === where.inputHash && r.createdAt > where.createdAt.gt).sort((a, b) => +b.createdAt - +a.createdAt)[0] ?? null),
  },
  reviewLock: {
    create: vi.fn(async ({ data }: { data: Lock }) => {
      if (locks.some((l) => key(l.userId, l.hash) === key(data.userId, data.hash))) throw Object.assign(new Error("unique"), { code: "P2002" });
      locks.push({ ...data });
    }),
    findUnique: vi.fn(async ({ where }: { where: { userId_hash: { userId: string; hash: string } } }) =>
      locks.find((l) => l.userId === where.userId_hash.userId && l.hash === where.userId_hash.hash) ?? null),
    updateMany: vi.fn(async ({ where, data }: { where: { userId: string; hash: string; expiresAt?: { lte: Date } }; data: Partial<Lock> }) => {
      const hit = locks.filter((l) => l.userId === where.userId && l.hash === where.hash && (!where.expiresAt || l.expiresAt <= where.expiresAt.lte));
      for (const l of hit) Object.assign(l, data);
      return { count: hit.length };
    }),
    deleteMany: vi.fn(async ({ where }: { where: { userId: string; hash: string } }) => {
      const before = locks.length;
      locks = locks.filter((l) => !(l.userId === where.userId && l.hash === where.hash));
      return { count: before - locks.length };
    }),
  },
};
vi.mock("@/lib/db", () => ({ db: () => fakeDb }));

const { runDeduped, SubmissionBlockedError, submissionKey } = await import("@/lib/reviews/dedupe");
const { reviewResult } = await import("@/lib/review/types");

const result = reviewResult.parse({
  summary: "s", overall_assessment: null, status: "complete", provider: "jev", model: "m", findings: [], positive_observations: [], limitations: [], files: [],
});
const opts = { replayTtlMs: 600_000 };
const T0 = new Date("2026-11-29T12:00:00Z");

beforeEach(() => {
  locks = [];
  reviews = [];
  vi.clearAllMocks();
});

describe("durable dedupe", () => {
  it("runs once, releases the lock, and returns the result", async () => {
    const run = vi.fn(async () => result);
    expect(await runDeduped("u1", "h", run, opts, () => T0)).toBe(result);
    expect(run).toHaveBeenCalledOnce();
    expect(locks).toEqual([]);
  });

  it("replays a stored review for the same user without running again", async () => {
    reviews.push({ id: "r1", userId: "u1", inputHash: "h", createdAt: new Date(T0.getTime() - 60_000), result });
    const run = vi.fn(async () => result);
    const out = await runDeduped("u1", "h", run, opts, () => T0);
    expect(run).not.toHaveBeenCalled();
    expect(out).toMatchObject({ cached: true, review_id: "r1" });
  });

  it("does not replay another user's review, an old one, or when replay is off", async () => {
    reviews.push({ id: "r1", userId: "u2", inputHash: "h", createdAt: T0, result });
    reviews.push({ id: "r2", userId: "u1", inputHash: "h", createdAt: new Date(T0.getTime() - 2_000_000), result });
    const run = vi.fn(async () => result);
    await runDeduped("u1", "h", run, opts, () => T0);
    await runDeduped("u1", "h", run, { replayTtlMs: 0 }, () => T0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("blocks an identical submission while one is running", async () => {
    locks.push({ userId: "u1", hash: "h", state: "running", expiresAt: new Date(T0.getTime() + 60_000) });
    const run = vi.fn(async () => result);
    await expect(runDeduped("u1", "h", run, opts, () => T0)).rejects.toMatchObject({ reason: "running" });
    expect(run).not.toHaveBeenCalled();
    expect(locks).toHaveLength(1); // the other instance's lock is untouched
  });

  it("takes over an expired lock", async () => {
    locks.push({ userId: "u1", hash: "h", state: "running", expiresAt: new Date(T0.getTime() - 1) });
    const run = vi.fn(async () => result);
    await runDeduped("u1", "h", run, opts, () => T0);
    expect(run).toHaveBeenCalledOnce();
    expect(locks).toEqual([]);
  });

  it("blocks after an outcome-unknown failure, then allows it once the block expires", async () => {
    const uncertain = Object.assign(new Error("timeout"), { outcomeUncertain: true });
    await expect(runDeduped("u1", "h", async () => { throw uncertain; }, opts, () => T0)).rejects.toBe(uncertain);
    const run = vi.fn(async () => result);
    await expect(runDeduped("u1", "h", run, opts, () => new Date(T0.getTime() + 30_000))).rejects.toBeInstanceOf(SubmissionBlockedError);
    await expect(runDeduped("u1", "h", run, opts, () => new Date(T0.getTime() + 30_000))).rejects.toMatchObject({ reason: "uncertain" });
    await runDeduped("u1", "h", run, opts, () => new Date(T0.getTime() + 61_000));
    expect(run).toHaveBeenCalledOnce();
  });

  it("releases the lock after an ordinary failure so a retry is allowed", async () => {
    await expect(runDeduped("u1", "h", async () => { throw new Error("bad input"); }, opts, () => T0)).rejects.toThrow("bad input");
    expect(locks).toEqual([]);
    const run = vi.fn(async () => result);
    await runDeduped("u1", "h", run, opts, () => T0);
    expect(run).toHaveBeenCalledOnce();
  });

  it("replays when another instance finished between the check and the lock", async () => {
    let first = true;
    fakeDb.review.findFirst.mockImplementation(async () => {
      if (first) { first = false; return null; }
      return { id: "r9", result } as never;
    });
    const run = vi.fn(async () => result);
    const out = await runDeduped("u1", "h", run, opts, () => T0);
    expect(run).not.toHaveBeenCalled();
    expect(out).toMatchObject({ cached: true, review_id: "r9" });
    expect(locks).toEqual([]);
  });

  it("keys differ by user and payload and are stable for identical submissions", () => {
    expect(submissionKey("a", { x: 1 })).not.toBe(submissionKey("b", { x: 1 }));
    expect(submissionKey("a", { x: 1 })).not.toBe(submissionKey("a", { x: 2 }));
    expect(submissionKey("a", { x: 1 })).toBe(submissionKey("a", { x: 1 }));
  });
});
