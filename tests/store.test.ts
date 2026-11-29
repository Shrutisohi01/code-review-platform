import { beforeEach, describe, expect, it, vi } from "vitest";

const review = { findFirst: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(), create: vi.fn() };
const githubInstallation = { findMany: vi.fn() };
const findingState = { upsert: vi.fn(), deleteMany: vi.fn() };
const user = { deleteMany: vi.fn(), findUnique: vi.fn() };
vi.mock("@/lib/db", () => ({ db: () => ({ review, findingState, user, githubInstallation }) }));

const { deleteAccount, deleteReview, exportAccount, purgeExpiredReviews, getReview, listReviews, saveReview, setFindingStatus } = await import("@/lib/reviews/store");

beforeEach(() => vi.clearAllMocks());

describe("review store ownership", () => {
  it("scopes every read and delete to the owner's user id", async () => {
    review.findMany.mockResolvedValue([]);
    review.findFirst.mockResolvedValue(null);
    review.deleteMany.mockResolvedValue({ count: 0 });

    await listReviews("u1", { q: "app" });
    expect(review.findMany.mock.calls[0]![0].where).toMatchObject({ userId: "u1" });

    expect(await getReview("u1", "r1")).toBeNull();
    expect(review.findFirst.mock.calls[0]![0].where).toEqual({ id: "r1", userId: "u1" });

    expect(await deleteReview("u1", "r1")).toBe(false);
    expect(review.deleteMany.mock.calls[0]![0].where).toEqual({ id: "r1", userId: "u1" });
  });

  it("refuses to change finding state on a review the caller does not own", async () => {
    review.findFirst.mockResolvedValue(null);
    expect(await setFindingStatus("intruder", "r1", "f1", "RESOLVED")).toBe(false);
    expect(findingState.upsert).not.toHaveBeenCalled();
    expect(findingState.deleteMany).not.toHaveBeenCalled();
  });

  it("saves and clears finding state for the owner", async () => {
    review.findFirst.mockResolvedValue({ id: "r1" });
    expect(await setFindingStatus("u1", "r1", "f1", "IGNORED")).toBe(true);
    expect(findingState.upsert).toHaveBeenCalledOnce();
    expect(await setFindingStatus("u1", "r1", "f1", null)).toBe(true);
    expect(findingState.deleteMany).toHaveBeenCalledWith({ where: { reviewId: "r1", findingId: "f1" } });
  });

  it("stores the review under the caller's id with the submitted code", async () => {
    review.create.mockResolvedValue({ id: "new" });
    const result = { status: "complete", provider: "jev", overall_assessment: null, findings: [] } as never;
    const id = await saveReview("u1", { mode: "paste", filename: "a.ts", code: "x=1", focus: "general", analysis: "jev_only" }, result);
    expect(id).toBe("new");
    expect(review.create.mock.calls[0]![0].data).toMatchObject({ userId: "u1", filename: "a.ts", source: "x=1", inputBytes: 3 });
  });
});

describe("account deletion", () => {
  it("deletes only the caller's own user row", async () => {
    user.deleteMany.mockResolvedValue({ count: 1 });
    expect(await deleteAccount("u1")).toBe(true);
    expect(user.deleteMany).toHaveBeenCalledWith({ where: { id: "u1" } });
    user.deleteMany.mockResolvedValue({ count: 0 });
    expect(await deleteAccount("gone")).toBe(false);
  });
});

describe("data export", () => {
  it("reads only the caller's rows and includes code, results and finding states", async () => {
    user.findUnique.mockResolvedValue({ name: "Me", email: "me@x", image: null, createdAt: new Date(0) });
    githubInstallation.findMany.mockResolvedValue([{ accountLogin: "me", accountType: "User", createdAt: new Date(0) }]);
    review.findMany.mockResolvedValue([
      { id: "r1", createdAt: new Date(0), mode: "diff", analysis: "jev_only", focus: "general", filename: null, githubRepo: "me/app", githubPr: 3, headSha: "h", baseSha: "b", source: "CODE", result: { ok: 1 }, findings: [{ findingId: "f1", status: "RESOLVED" }] },
    ]);
    const out = await exportAccount("u1");
    expect(user.findUnique.mock.calls[0]![0].where).toEqual({ id: "u1" });
    expect(githubInstallation.findMany.mock.calls[0]![0].where).toEqual({ userId: "u1" });
    expect(review.findMany.mock.calls[0]![0].where).toEqual({ userId: "u1" });
    expect(out!.reviews[0]).toMatchObject({ submittedCode: "CODE", github: { repo: "me/app", pullRequest: 3, headSha: "h" }, findingStates: { f1: "RESOLVED" } });
  });

  it("never selects token or session fields", async () => {
    user.findUnique.mockResolvedValue({ name: "Me", email: null, image: null, createdAt: new Date(0) });
    githubInstallation.findMany.mockResolvedValue([]);
    review.findMany.mockResolvedValue([]);
    await exportAccount("u1");
    expect(Object.keys(user.findUnique.mock.calls.at(-1)![0].select).sort()).toEqual(["createdAt", "email", "image", "name"]);
    expect(JSON.stringify(githubInstallation.findMany.mock.calls.at(-1)![0].select)).not.toMatch(/token|secret/i);
  });

  it("returns null for an account that no longer exists", async () => {
    user.findUnique.mockResolvedValue(null);
    githubInstallation.findMany.mockResolvedValue([]);
    review.findMany.mockResolvedValue([]);
    expect(await exportAccount("gone")).toBeNull();
  });
});

describe("retention purge", () => {
  it("does nothing when disabled", async () => {
    expect(await purgeExpiredReviews(0)).toBe(0);
    expect(await purgeExpiredReviews(-5)).toBe(0);
    expect(await purgeExpiredReviews(Number.NaN)).toBe(0);
    expect(review.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes only reviews older than the cutoff", async () => {
    review.deleteMany.mockResolvedValue({ count: 4 });
    const now = new Date("2026-12-01T00:00:00Z");
    expect(await purgeExpiredReviews(30, now)).toBe(4);
    expect(review.deleteMany.mock.calls[0]![0].where.createdAt.lt).toEqual(new Date("2026-11-01T00:00:00Z"));
  });
});
