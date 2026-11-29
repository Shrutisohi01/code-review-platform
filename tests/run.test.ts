import { beforeEach, describe, expect, it, vi } from "vitest";

const performReview = vi.fn();
const saveReview = vi.fn();
const purgeExpiredReviews = vi.fn(async () => 0);
const runDeduped = vi.fn();
const recordUsage = vi.fn();
const assertReviewQuota = vi.fn();

vi.mock("@/lib/review/service", () => ({ performReview, safeError: () => ({ status: 500, message: "Review failed." }) }));
vi.mock("@/lib/reviews/store", () => ({ saveReview, purgeExpiredReviews }));
vi.mock("@/lib/db", () => ({ db: () => ({}) }));
// Keep the real submissionKey (it defines the dedupe identity under test); fake only the database-backed runner.
vi.mock("@/lib/reviews/dedupe", async (orig) => ({ ...(await orig<typeof import("@/lib/reviews/dedupe")>()), runDeduped }));
vi.mock("@/lib/security/usage", () => ({
  assertReviewQuota, recordUsage, loadUsageLimits: () => ({}), claudeQuotaFor: () => ({}), QuotaExceededError: class extends Error {},
}));

const { executeReview } = await import("@/lib/reviews/run");

const input = { mode: "diff" as const, diff: "d", focus: "general", analysis: "jev_only" as const };
const base = { status: "complete", overall_assessment: "pass", limitations: [], findings: [] };

beforeEach(() => {
  vi.clearAllMocks();
  runDeduped.mockImplementation(async (_u: string, _h: string, fn: () => Promise<unknown>) => fn());
  performReview.mockResolvedValue({ ...base });
  saveReview.mockResolvedValue("r1");
});

describe("executeReview", () => {
  it("checks the quota, counts the run, reviews and saves with the PR reference", async () => {
    const github = { repo: "me/app", pr: 3, headSha: "h1", baseSha: "b1" };
    const out = await executeReview("u1", input, { github });
    expect(assertReviewQuota).toHaveBeenCalled();
    expect(recordUsage).toHaveBeenCalledWith("u1", "review");
    expect(saveReview).toHaveBeenCalledWith("u1", input, expect.anything(), expect.any(String), github);
    expect(out.review_id).toBe("r1");
  });

  it("marks a PR review incomplete and drops the assessment when files were not reviewed", async () => {
    const out = await executeReview("u1", input, { notReviewed: ["logo.png (binary file)"] });
    expect(out).toMatchObject({ status: "incomplete", overall_assessment: null });
    expect(out.limitations.at(-1)).toContain("logo.png (binary file)");
  });

  it("uses a different dedupe identity for a new commit of the same PR, and for another user", async () => {
    const hashes: string[] = [];
    runDeduped.mockImplementation(async (_u: string, h: string, fn: () => Promise<unknown>) => { hashes.push(h); return fn(); });
    const ref = (headSha: string) => ({ github: { repo: "me/app", pr: 3, headSha, baseSha: "b" } });
    await executeReview("u1", input, ref("h1"));
    await executeReview("u1", input, ref("h2"));
    await executeReview("u2", input, ref("h1"));
    await executeReview("u1", input, ref("h1"));
    expect(new Set(hashes).size).toBe(3);
    expect(hashes[0]).toBe(hashes[3]);
  });

  it("does not save or count anything when the quota is exhausted", async () => {
    assertReviewQuota.mockRejectedValueOnce(new Error("quota"));
    await expect(executeReview("u1", input)).rejects.toThrow("quota");
    expect(recordUsage).not.toHaveBeenCalled();
    expect(performReview).not.toHaveBeenCalled();
  });

  it("runs the retention purge only after a save, using the configured days", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.01);
    vi.stubEnv("REVIEW_RETENTION_DAYS", "30");
    await executeReview("u1", input);
    expect(purgeExpiredReviews).toHaveBeenCalledWith(30);
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    purgeExpiredReviews.mockClear();
    await executeReview("u1", input);
    expect(purgeExpiredReviews).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("does not fail the review when the purge fails", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.01);
    purgeExpiredReviews.mockRejectedValueOnce(new Error("db down"));
    await expect(executeReview("u1", input)).resolves.toMatchObject({ review_id: "r1" });
    vi.restoreAllMocks();
  });
});
