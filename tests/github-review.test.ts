import { beforeEach, describe, expect, it, vi } from "vitest";

const currentUser = vi.fn();
const ownsInstallation = vi.fn();
const gh = { getPull: vi.fn(), getPullDiff: vi.fn() };
const executeReview = vi.fn();
const rateLimitedDb = vi.fn();

vi.mock("@/lib/auth", () => ({ currentUser }));
vi.mock("@/lib/github/server", () => ({ githubClient: () => gh, ownsInstallation, STATE_COOKIE: "c" }));
vi.mock("@/lib/reviews/run", () => ({ executeReview, reviewErrorResponse: () => new Response(JSON.stringify({ error: "x" }), { status: 500 }) }));
vi.mock("@/lib/security/usage", () => ({ rateLimitedDb }));
vi.mock("@/lib/github/config", async (orig) => ({ ...(await orig<typeof import("@/lib/github/config")>()), githubConfigured: () => true }));

const { POST } = await import("@/app/api/github/review/route");
const { GithubError } = await import("@/lib/github");

const post = (body: unknown) => POST(new Request("http://x/api/github/review", { method: "POST", body: JSON.stringify(body) }));
const valid = { installationId: 7, repo: "me/app", pull: 3 };
const diff = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
const pr = { number: 3, headSha: "h1", baseSha: "b1" };

beforeEach(() => {
  vi.clearAllMocks();
  currentUser.mockResolvedValue({ id: "u1" });
  ownsInstallation.mockResolvedValue(true);
  rateLimitedDb.mockResolvedValue(false);
  gh.getPull.mockResolvedValue(pr);
  gh.getPullDiff.mockResolvedValue(diff);
  executeReview.mockResolvedValue({ review_id: "r1" });
});

describe("POST /api/github/review", () => {
  it("requires sign-in and makes no GitHub call without it", async () => {
    currentUser.mockResolvedValue(null);
    expect((await post(valid)).status).toBe(401);
    expect(gh.getPull).not.toHaveBeenCalled();
  });

  it("refuses an installation the user has not linked, before any GitHub call", async () => {
    ownsInstallation.mockResolvedValue(false);
    expect((await post(valid)).status).toBe(404);
    expect(ownsInstallation).toHaveBeenCalledWith("u1", 7);
    expect(gh.getPull).not.toHaveBeenCalled();
    expect(executeReview).not.toHaveBeenCalled();
  });

  it("rejects bad input and thorough mode", async () => {
    expect((await post({ ...valid, pull: -1 })).status).toBe(422);
    expect((await post({ ...valid, installationId: "7" })).status).toBe(422);
    expect((await post({ ...valid, analysis: "thorough" })).status).toBe(422);
  });

  it("applies the per-minute rate limit", async () => {
    rateLimitedDb.mockResolvedValue(true);
    expect((await post(valid)).status).toBe(429);
    expect(gh.getPull).not.toHaveBeenCalled();
  });

  it("reviews the diff and records the repo, PR and exact commits", async () => {
    const res = await post({ ...valid, analysis: "jev_only" });
    expect(res.status).toBe(200);
    const [userId, input, opts] = executeReview.mock.calls[0]!;
    expect(userId).toBe("u1");
    expect(input).toMatchObject({ mode: "diff", analysis: "jev_only", diff: expect.stringContaining("src/a.ts") });
    expect(opts.github).toEqual({ repo: "me/app", pr: 3, headSha: "h1", baseSha: "b1" });
    expect(opts.notReviewed).toEqual([]);
  });

  it("reports files that were dropped so the review is not presented as complete", async () => {
    gh.getPullDiff.mockResolvedValue(diff + "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n");
    await post(valid);
    expect(executeReview.mock.calls[0]![2].notReviewed).toEqual(["logo.png (binary file)"]);
  });

  it("returns 422 with the reasons when nothing in the PR can be reviewed", async () => {
    gh.getPullDiff.mockResolvedValue("diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n");
    const res = await post(valid);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("logo.png (binary file)");
    expect(executeReview).not.toHaveBeenCalled();
  });

  it("maps GitHub failures to safe statuses", async () => {
    for (const [kind, status] of [["not_found", 404], ["rate_limited", 429], ["too_large", 422], ["upstream_unavailable", 502]] as const) {
      gh.getPull.mockRejectedValueOnce(new GithubError(kind));
      expect((await post(valid)).status).toBe(status);
    }
  });
});
