import { beforeEach, describe, expect, it, vi } from "vitest";

const performReview = vi.fn();
const saveReview = vi.fn();
const runDeduped = vi.fn();
const recordUsage = vi.fn();
const assertReviewQuota = vi.fn();

vi.mock("@/lib/review/service", () => ({ performReview, safeError: () => ({ status: 500, message: "Review failed." }) }));
vi.mock("@/lib/reviews/store", () => ({ saveReview }));
vi.mock("@/lib/reviews/dedupe", () => ({ runDeduped, SubmissionBlockedError: class extends Error {} }));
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
});
