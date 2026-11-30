import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GithubClient, GithubError } from "@/lib/github";
import type { Finding } from "@/lib/review/types";

const currentUser = vi.fn();
const gh = { getPull: vi.fn(), getPullDiff: vi.fn(), createPullReview: vi.fn() };
const store = { claimPublication: vi.fn(), finishPublication: vi.fn(), listPublications: vi.fn() };
const getReview = vi.fn();
const rateLimitedDb = vi.fn();

class AlreadyPublishedError extends Error {
  constructor(public findingIds: string[]) { super("dup"); }
}
vi.mock("@/lib/auth", () => ({ currentUser }));
vi.mock("@/lib/github/server", () => ({ githubClient: () => gh, linkedInstallations: async () => [{ installationId: 7 }] }));
vi.mock("@/lib/reviews/publish-store", () => ({ ...store, AlreadyPublishedError }));
vi.mock("@/lib/reviews/store", () => ({ getReview }));
vi.mock("@/lib/security/usage", () => ({ rateLimitedDb }));
vi.mock("@/lib/github/config", async (orig) => ({ ...(await orig<typeof import("@/lib/github/config")>()), githubConfigured: () => true }));

const { GET, POST } = await import("@/app/api/reviews/[id]/publish/route");

const diff = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n one\n+two\n+three\n";
const finding = (id: string, o: Partial<Finding> = {}): Finding => ({
  id, title: "T", severity: "high", category: "security", file_path: "src/a.ts", start_line: 2, end_line: 3, description: "d", impact: null,
  suggested_fix: null, suggested_code: null, confidence: 0.9, providers: ["jev", "claude"], origin: "jev_enhanced", claude_verdict: "validated", evidence: "proof",
  uncertainty: null, claude_confidence: "high", location_precision: "region", jev_severity: null, ...o,
});
const H1 = "a1".repeat(20);
const H2 = "b2".repeat(20);
const ctx = (id = "r1") => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), ctx());
const ok = { findingIds: ["f1"], headSha: H1, approved: true };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GITHUB_PUBLISH_ENABLED = "true";
  currentUser.mockResolvedValue({ id: "u1" });
  rateLimitedDb.mockResolvedValue(false);
  getReview.mockResolvedValue({ id: "r1", github: { repo: "me/app", pr: 3, headSha: H1 }, result: { analysis_mode: "standard", findings: [finding("f1"), finding("f2", { end_line: 40, start_line: 40 }), finding("fj", { providers: ["jev"], origin: "jev_only", claude_verdict: null, evidence: null })] } });
  gh.getPull.mockResolvedValue({ headSha: H1, state: "open" });
  gh.getPullDiff.mockResolvedValue(diff);
  gh.createPullReview.mockResolvedValue({ id: "99", url: "https://github.com/me/app/pull/3#r" });
  store.claimPublication.mockResolvedValue("pub1");
  store.finishPublication.mockResolvedValue(undefined);
  store.listPublications.mockResolvedValue([]);
});

describe("POST publish: guards", () => {
  it("needs sign-in", async () => {
    currentUser.mockResolvedValue(null);
    expect((await post(ok)).status).toBe(401);
  });
  it("is off unless the flag is exactly true, and then touches nothing", async () => {
    process.env.GITHUB_PUBLISH_ENABLED = "yes";
    expect((await post(ok)).status).toBe(403);
    expect(gh.getPull).not.toHaveBeenCalled();
    expect(store.claimPublication).not.toHaveBeenCalled();
  });
  it("requires explicit approval and at least one finding", async () => {
    expect((await post({ ...ok, approved: false })).status).toBe(422);
    expect((await post({ ...ok, approved: undefined })).status).toBe(422);
    expect((await post({ ...ok, findingIds: [] })).status).toBe(422);
    expect(gh.createPullReview).not.toHaveBeenCalled();
  });
  it("refuses when the PR moved since the preview", async () => {
    expect((await post({ ...ok, headSha: "c3".repeat(20) })).status).toBe(409);
    gh.getPull.mockResolvedValue({ headSha: H2, state: "open" });
    expect((await post({ ...ok, headSha: H2 })).status).toBe(409); // review analysed h1
    expect(gh.createPullReview).not.toHaveBeenCalled();
  });
  it("refuses a closed PR", async () => {
    gh.getPull.mockResolvedValue({ headSha: H1, state: "closed" });
    expect((await post(ok)).status).toBe(409);
  });
  it("refuses findings that are not eligible inline comments", async () => {
    expect((await post({ ...ok, findingIds: ["f2"] })).status).toBe(422);
    expect((await post({ ...ok, findingIds: ["nope"] })).status).toBe(422);
    expect(store.claimPublication).not.toHaveBeenCalled();
  });
  it("is rate limited", async () => {
    rateLimitedDb.mockResolvedValue(true);
    expect((await post(ok)).status).toBe(429);
    expect(gh.getPull).not.toHaveBeenCalled();
  });
  it("does not send when the findings are already claimed", async () => {
    store.claimPublication.mockRejectedValue(new AlreadyPublishedError(["f1"]));
    expect((await post(ok)).status).toBe(409);
    expect(gh.createPullReview).not.toHaveBeenCalled();
  });
});

describe("POST publish: sending", () => {
  it("posts one COMMENT review pinned to the reviewed commit, claiming before sending", async () => {
    const res = await post(ok);
    expect(res.status).toBe(200);
    expect(store.claimPublication.mock.invocationCallOrder[0]).toBeLessThan(gh.createPullReview.mock.invocationCallOrder[0]!);
    const payload = gh.createPullReview.mock.calls[0]![3];
    expect(payload).toMatchObject({ event: "COMMENT", commit_id: H1 });
    expect(payload.comments).toHaveLength(1);
    expect(store.finishPublication).toHaveBeenCalledWith("pub1", { status: "posted", githubReviewId: "99", githubUrl: expect.any(String) });
  });
  it("posts Claude's text with the automated notice and marker, and ignores any client-supplied text", async () => {
    await post({ ...ok, edits: { f1: "attacker text @someone" } });
    const body = gh.createPullReview.mock.calls[0]![3].comments[0].body as string;
    expect(body).toContain("Evidence: proof");
    expect(body).not.toContain("attacker text");
    expect(body).toContain("Automated review finding");
    expect(body).toContain("jev-review:r1:f1");
  });
  it("refuses a JEV-only finding and a JEV-only review", async () => {
    expect((await post({ ...ok, findingIds: ["fj"] })).status).toBe(422);
    getReview.mockResolvedValue({ id: "r1", github: { repo: "me/app", pr: 3, headSha: H1 }, result: { analysis_mode: "jev_only", findings: [finding("f1")] } });
    expect((await post(ok)).status).toBe(422);
    expect(store.claimPublication).not.toHaveBeenCalled();
    expect(gh.createPullReview).not.toHaveBeenCalled();
  });
  it("on a definite GitHub refusal releases the claim and says nothing was posted", async () => {
    gh.createPullReview.mockRejectedValue(new GithubError("invalid", 422));
    const res = await post(ok);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("Nothing was posted");
    expect(store.finishPublication).toHaveBeenCalledWith("pub1", expect.objectContaining({ status: "failed" }));
  });
  it.each([["network", new GithubError("upstream_unavailable")], ["5xx", new GithubError("upstream_unavailable", 502)], ["garbled", new GithubError("malformed_response", 200)]])(
    "keeps findings locked when the outcome is uncertain (%s)",
    async (_n, err) => {
      gh.createPullReview.mockRejectedValue(err);
      const res = await post(ok);
      expect(res.status).toBe(502);
      expect((await res.json()).error).toContain("locked");
      expect(store.finishPublication).toHaveBeenCalledWith("pub1", expect.objectContaining({ status: "unknown" }));
    },
  );
});

describe("GET preview", () => {
  it("returns the comments without writing anything, and reports staleness", async () => {
    gh.getPull.mockResolvedValue({ headSha: H2, state: "open" });
    const res = await GET(new Request("http://x"), ctx());
    const b = await res.json();
    expect(b.fresh).toContain("new commits");
    expect(b.comments).toHaveLength(1);
    expect(b.ineligible).toHaveLength(2);
    expect(gh.createPullReview).not.toHaveBeenCalled();
    expect(store.claimPublication).not.toHaveBeenCalled();
  });
  it("marks findings already published as taken", async () => {
    store.listPublications.mockResolvedValue([{ status: "posted", findingIds: ["f1"] }]);
    const b = await (await GET(new Request("http://x"), ctx())).json();
    expect(b.comments[0].taken).toBe(true);
  });
});

describe("GithubClient.createPullReview", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const cfg = { appId: "1", slug: "a", clientId: "c", clientSecret: "s", privateKey };
  it("asks for a write token only for the post and keeps read tokens read-only", async () => {
    const calls: { url: string; body: string }[] = [];
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      if (String(url).includes("access_tokens")) return new Response(JSON.stringify({ token: "t", expires_at: new Date(Date.now() + 3_600_000).toISOString() }), { status: 201 });
      return new Response(JSON.stringify({ id: 5, html_url: "https://github.com/x" }), { status: 200 });
    });
    const c = new GithubClient(cfg, f as unknown as typeof fetch);
    await c.installationToken(7);
    await c.createPullReview(7, "me/app", 3, { event: "COMMENT" });
    const perms = calls.filter((x) => x.url.includes("access_tokens")).map((x) => JSON.parse(x.body).permissions.pull_requests);
    expect(perms).toEqual(["read", "write"]);
    expect(calls.at(-1)!.url).toBe("https://api.github.com/repos/me/app/pulls/3/reviews");
  });
});
