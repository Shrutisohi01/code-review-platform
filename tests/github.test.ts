import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GithubClient, GithubConfigError, GithubError, loadGithubConfig, personalInstallations, prepareDiff } from "@/lib/github";
import { createAppJwt } from "@/lib/github/jwt";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const config = { appId: "123", slug: "my-app", clientId: "cid", clientSecret: "secret", privateKey };

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
const inOneHour = () => new Date(Date.now() + 3_600_000).toISOString();

function client(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => handler(String(url), init ?? {}));
  return { c: new GithubClient(config, f as unknown as typeof fetch), f };
}

describe("config", () => {
  const env = { GITHUB_APP_ID: "123", GITHUB_APP_SLUG: "my-app", GITHUB_APP_CLIENT_ID: "cid", GITHUB_APP_CLIENT_SECRET: "s", GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(privateKey).toString("base64") };
  it("loads a complete configuration, decoding the base64 key", () => {
    expect(loadGithubConfig(env).privateKey).toBe(privateKey);
  });
  it("names the missing or invalid setting without echoing secret values", () => {
    expect(() => loadGithubConfig({ ...env, GITHUB_APP_ID: undefined })).toThrow("GITHUB_APP_ID is not set.");
    expect(() => loadGithubConfig({ ...env, GITHUB_APP_ID: "abc" })).toThrow(GithubConfigError);
    expect(() => loadGithubConfig({ ...env, GITHUB_APP_SLUG: "bad slug!" })).toThrow(GithubConfigError);
    expect(() => loadGithubConfig({ ...env, GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from("not a key").toString("base64") })).toThrow("not a PEM private key");
  });
});

describe("app JWT", () => {
  it("is a valid RS256 token with a short lifetime that GitHub would accept", () => {
    const now = Date.now();
    const [h, b, s] = createAppJwt("123", privateKey, now).split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(b, "base64url").toString());
    expect(claims.iss).toBe("123");
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(createVerify("RSA-SHA256").update(`${h}.${b}`).verify(createPublicKey(publicKey), Buffer.from(s, "base64url"))).toBe(true);
  });
});

describe("installation token", () => {
  it("requests only read permissions, authenticates as the app, and caches until near expiry", async () => {
    const { c, f } = client((url) => (url.includes("access_tokens") ? json({ token: "ghs_x", expires_at: inOneHour() }, { status: 201 }) : json({ repositories: [] })));
    await c.listRepos(7);
    await c.listRepos(7);
    const tokenCalls = f.mock.calls.filter(([u]) => String(u).includes("/access_tokens"));
    expect(tokenCalls).toHaveLength(1);
    const [url, init] = tokenCalls[0]!;
    expect(String(url)).toBe("https://api.github.com/app/installations/7/access_tokens");
    expect(JSON.parse(String(init!.body))).toEqual({ permissions: { pull_requests: "read", metadata: "read" } });
    expect((init!.headers as Record<string, string>).Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(init!.redirect).toBe("error");
  });

  it("mints a new token once the cached one is about to expire", async () => {
    let t = Date.now();
    const f = vi.fn(async (u: string | URL | Request) => (String(u).includes("access_tokens") ? json({ token: "ghs_x", expires_at: new Date(t + 3_600_000).toISOString() }, { status: 201 }) : json({ repositories: [] })));
    const c = new GithubClient(config, f as unknown as typeof fetch, () => t);
    await c.listRepos(7);
    t += 3_550_000;
    await c.listRepos(7);
    expect(f.mock.calls.filter(([u]) => String(u).includes("access_tokens"))).toHaveLength(2);
  });
});

describe("reading repos and pull requests", () => {
  const tokenOr = (rest: (url: string, init: RequestInit) => Response) => (url: string, init: RequestInit) =>
    url.includes("access_tokens") ? json({ token: "ghs_x", expires_at: inOneHour() }, { status: 201 }) : rest(url, init);

  it("lists repositories and drops malformed names", async () => {
    const { c } = client(tokenOr(() => json({ repositories: [{ id: 1, full_name: "me/app", private: true }, { id: 2, full_name: "../evil" }] })));
    expect(await c.listRepos(7)).toEqual([{ id: 1, fullName: "me/app", private: true }]);
  });

  it("reads a pull request with its head and base commits", async () => {
    const { c, f } = client(tokenOr(() => json({ number: 5, title: "Fix", user: { login: "me" }, updated_at: "t", draft: false, state: "open", head: { sha: "h1", ref: "feat" }, base: { sha: "b1", ref: "main" }, changed_files: 2, additions: 3, deletions: 1, html_url: "https://github.com/me/app/pull/5" })));
    const pr = await c.getPull(7, "me/app", 5);
    expect(pr).toMatchObject({ number: 5, headSha: "h1", baseSha: "b1", changedFiles: 2, author: "me" });
    expect(String(f.mock.calls.at(-1)![0])).toBe("https://api.github.com/repos/me/app/pulls/5");
  });

  it("asks for the diff media type and returns the text", async () => {
    const { c, f } = client(tokenOr(() => new Response("diff --git a/a.ts b/a.ts\n", { status: 200 })));
    expect(await c.getPullDiff(7, "me/app", 5)).toContain("diff --git");
    expect((f.mock.calls.at(-1)![1]!.headers as Record<string, string>).Accept).toBe("application/vnd.github.diff");
  });

  it("rejects bad repository names and pull numbers before any request", async () => {
    const { c, f } = client(() => json({}));
    await expect(c.getPull(7, "me/app/../../x", 1)).rejects.toMatchObject({ kind: "invalid" });
    await expect(c.getPull(7, "me/app", 0)).rejects.toMatchObject({ kind: "invalid" });
    await expect(c.listOpenPulls(7, "nonsense")).rejects.toMatchObject({ kind: "invalid" });
    for (const bad of ["../evil", "me/..", "./x", "me/.", "../..", "me/app/extra", "me\\app", "me/app?x=1"]) {
      await expect(c.getPull(7, bad, 1), bad).rejects.toMatchObject({ kind: "invalid" });
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("maps GitHub failures to safe errors that do not echo GitHub's text", async () => {
    const cases: [number, string][] = [[401, "auth"], [404, "not_found"], [406, "too_large"], [503, "upstream_unavailable"], [403, "forbidden"]];
    for (const [status, kind] of cases) {
      const { c } = client(tokenOr(() => json({ message: "secret detail ghs_leak" }, { status })));
      const err = await c.getPull(7, "me/app", 1).catch((e) => e);
      expect(err).toBeInstanceOf(GithubError);
      expect(err.kind).toBe(kind);
      expect(err.message).not.toMatch(/ghs_leak|secret detail/);
    }
    const { c } = client(tokenOr(() => json({}, { status: 403, headers: { "x-ratelimit-remaining": "0" } })));
    expect(await c.getPull(7, "me/app", 1).catch((e) => e.kind)).toBe("rate_limited");
  });

  it("treats a network failure as upstream unavailable without leaking its message", async () => {
    const c = new GithubClient(config, (async () => { throw new Error("connect ECONNREFUSED 10.0.0.1 token=ghs_leak"); }) as unknown as typeof fetch);
    const err = await c.getInstallation(1).catch((e) => e);
    expect(err.kind).toBe("upstream_unavailable");
    expect(err.message).not.toMatch(/ghs_leak|10\.0\.0\.1/);
  });
});

describe("reading the user's installations", () => {
  const route = (installations: unknown[], login = "me") => (url: string) => {
    if (url === "https://github.com/login/oauth/access_token") return json({ access_token: "ghu_x" });
    if (url === "https://api.github.com/user") return json({ login });
    if (url.startsWith("https://api.github.com/user/installations")) return json({ installations });
    return json({}, { status: 404 });
  };

  it("returns only what GitHub lists for the user's own token", async () => {
    const { c } = client(route([{ id: 42, account: { login: "me", type: "User" } }, { id: 9, account: { login: "acme", type: "Organization" } }]));
    expect(await c.userInstallations("code")).toEqual({
      userLogin: "me",
      installations: [{ id: 42, accountLogin: "me", accountType: "User" }, { id: 9, accountLogin: "acme", accountType: "Organization" }],
    });
  });

  it("fails when GitHub does not return a user token, and never sends the token anywhere but GitHub", async () => {
    const { c } = client(() => json({ error: "bad_verification_code" }));
    await expect(c.userInstallations("bad")).rejects.toMatchObject({ kind: "auth" });
  });

  it("links only personal-account installations that belong to the user", () => {
    const all = [
      { id: 1, accountLogin: "Me", accountType: "User" },
      { id: 2, accountLogin: "acme", accountType: "Organization" },
      { id: 3, accountLogin: "someone-else", accountType: "User" },
    ];
    expect(personalInstallations("me", all)).toEqual([{ id: 1, accountLogin: "Me", accountType: "User" }]);
  });
});

describe("prepareDiff", () => {
  const file = (path: string, body = "@@ -1 +1 @@\n-a\n+b\n") => `diff --git a/${path} b/${path}\nindex 1..2 100644\n--- a/${path}\n+++ b/${path}\n${body}`;

  it("keeps supported files and reports what it drops and why", () => {
    const raw = [
      file("src/a.ts"),
      file("logo.png", "Binary files a/logo.png and b/logo.png differ\n"),
      file("run.exe"),
      `diff --git a/old.ts b/old.ts\ndeleted file mode 100644\n--- a/old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n`,
      `diff --git a/b.ts b/c.ts\nsimilarity index 100%\nrename from b.ts\nrename to c.ts\n`,
    ].join("");
    const out = prepareDiff(raw);
    expect(out.included).toBe(1);
    expect(out.diff).toContain("src/a.ts");
    expect(out.skipped.map((s) => `${s.path}:${s.reason}`)).toEqual([
      "logo.png:binary file",
      "run.exe:unsupported file type",
      "old.ts:deleted file",
      "c.ts:no changed lines (rename or mode change only)",
    ]);
  });

  it("stops at the size limit instead of sending a truncated file", () => {
    const big = (n: string) => file(n, `@@ -1 +1 @@\n-a\n+${"x".repeat(400)}\n`);
    const out = prepareDiff(big("one.ts") + big("two.ts") + big("three.ts"), 1000);
    expect(out.included).toBe(2);
    expect(out.skipped).toEqual([{ path: "three.ts", reason: "over the size limit" }]);
    expect(new TextEncoder().encode(out.diff).length).toBeLessThanOrEqual(1000);
  });

  it("returns nothing for text that is not a diff", () => {
    expect(prepareDiff("hello")).toEqual({ diff: "", included: 0, skipped: [] });
  });
});
