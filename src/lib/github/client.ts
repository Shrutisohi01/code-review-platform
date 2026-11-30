import { GITHUB_API, GITHUB_WEB, type GithubConfig } from "./config";
import { errorFromStatus, GithubError } from "./errors";
import { createAppJwt } from "./jwt";

type Fetch = typeof fetch;

// owner/name as GitHub allows them, but never a "." or ".." segment (it would climb out of /repos/ in the URL).
const REPO = /^(?!\.+\/)(?!.*\/\.+$)[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_DIFF_BYTES = 5_000_000;
const PAGE = 100;
const MAX_PAGES = 5;

export interface Repo {
  id: number;
  fullName: string;
  private: boolean;
}
export interface PullSummary {
  number: number;
  title: string;
  author: string | null;
  updatedAt: string;
  draft: boolean;
}
export interface PullDetail extends PullSummary {
  state: string;
  headSha: string;
  baseSha: string;
  headRef: string;
  baseRef: string;
  changedFiles: number;
  additions: number;
  deletions: number;
  url: string;
}
export interface InstallationInfo {
  id: number;
  accountLogin: string;
  accountType: string;
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * Read-only GitHub client. The destination is pinned, redirects are errors, tokens are never logged,
 * and installation tokens are requested with only pull_requests:read and metadata:read.
 */
export class GithubClient {
  private tokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly config: GithubConfig,
    private readonly fetchImpl: Fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new GithubError("upstream_unavailable"); // network error text is discarded
    }
  }

  private headers(token: string, accept = "application/vnd.github+json"): Record<string, string> {
    return { Authorization: `Bearer ${token}`, Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "code-review-platform" };
  }

  private async json(res: Response): Promise<unknown> {
    if (!res.ok) throw errorFromStatus(res.status, res.headers.get("x-ratelimit-remaining"));
    try {
      return await res.json();
    } catch {
      throw new GithubError("malformed_response", res.status);
    }
  }

  private appJwt() {
    return createAppJwt(this.config.appId, this.config.privateKey, this.now());
  }

  /** "read" tokens carry pull_requests:read only. "write" is requested solely when publishing an approved review. */
  async installationToken(installationId: number, scope: "read" | "write" = "read"): Promise<string> {
    const key = `${installationId}:${scope}`;
    const cached = this.tokens.get(key);
    if (cached && cached.expiresAt - 60_000 > this.now()) return cached.token;
    const res = await this.send(`${GITHUB_API}/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: { ...this.headers(this.appJwt()), "Content-Type": "application/json" },
      body: JSON.stringify({ permissions: { pull_requests: scope, metadata: "read" } }),
    });
    const body = asObj(await this.json(res));
    const token = str(body.token);
    const expiresAt = Date.parse(str(body.expires_at));
    if (!token || Number.isNaN(expiresAt)) throw new GithubError("malformed_response", res.status);
    this.tokens.set(key, { token, expiresAt });
    return token;
  }

  /**
   * Posts one pull request review (event COMMENT). Returns the outcome so callers can tell a definite refusal
   * (nothing was created, safe to retry) from an uncertain one (the request may have been applied).
   */
  async createPullReview(installationId: number, fullName: string, pullNumber: number, payload: object): Promise<{ id: string; url: string | null }> {
    this.checkPull(fullName, pullNumber);
    const token = await this.installationToken(installationId, "write");
    const res = await this.send(`${GITHUB_API}/repos/${this.repoPath(fullName)}/pulls/${pullNumber}/reviews`, {
      method: "POST",
      headers: { ...this.headers(token), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const b = asObj(await this.json(res));
    if (!num(b.id)) throw new GithubError("malformed_response", res.status);
    return { id: String(num(b.id)), url: str(b.html_url) || null };
  }

  async getInstallation(installationId: number): Promise<InstallationInfo> {
    const res = await this.send(`${GITHUB_API}/app/installations/${installationId}`, { headers: this.headers(this.appJwt()) });
    const b = asObj(await this.json(res));
    const account = asObj(b.account);
    if (!num(b.id) || !str(account.login)) throw new GithubError("malformed_response", res.status);
    return { id: num(b.id), accountLogin: str(account.login), accountType: str(account.type) };
  }

  async listRepos(installationId: number): Promise<Repo[]> {
    const token = await this.installationToken(installationId);
    const out: Repo[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await this.send(`${GITHUB_API}/installation/repositories?per_page=${PAGE}&page=${page}`, { headers: this.headers(token) });
      const list = asObj(await this.json(res)).repositories;
      if (!Array.isArray(list)) throw new GithubError("malformed_response", res.status);
      for (const r of list.map(asObj)) if (REPO.test(str(r.full_name))) out.push({ id: num(r.id), fullName: str(r.full_name), private: r.private === true });
      if (list.length < PAGE) break;
    }
    return out;
  }

  private checkPull(fullName: string, pullNumber: number) {
    this.repoPath(fullName);
    if (!Number.isInteger(pullNumber) || pullNumber < 1) throw new GithubError("invalid");
  }

  private repoPath(fullName: string): string {
    if (!REPO.test(fullName)) throw new GithubError("invalid");
    return fullName;
  }

  async listOpenPulls(installationId: number, fullName: string): Promise<PullSummary[]> {
    this.repoPath(fullName);
    const token = await this.installationToken(installationId);
    const res = await this.send(`${GITHUB_API}/repos/${this.repoPath(fullName)}/pulls?state=open&sort=updated&direction=desc&per_page=30`, { headers: this.headers(token) });
    const list = await this.json(res);
    if (!Array.isArray(list)) throw new GithubError("malformed_response", res.status);
    return list.map((p) => this.summary(asObj(p)));
  }

  private summary(p: Record<string, unknown>): PullSummary {
    return { number: num(p.number), title: str(p.title), author: str(asObj(p.user).login) || null, updatedAt: str(p.updated_at), draft: p.draft === true };
  }

  async getPull(installationId: number, fullName: string, pullNumber: number): Promise<PullDetail> {
    this.checkPull(fullName, pullNumber);
    const token = await this.installationToken(installationId);
    const res = await this.send(`${GITHUB_API}/repos/${this.repoPath(fullName)}/pulls/${pullNumber}`, { headers: this.headers(token) });
    const p = asObj(await this.json(res));
    const head = asObj(p.head);
    const base = asObj(p.base);
    if (!str(head.sha) || !str(base.sha)) throw new GithubError("malformed_response", res.status);
    return {
      ...this.summary(p),
      state: str(p.state),
      headSha: str(head.sha),
      baseSha: str(base.sha),
      headRef: str(head.ref),
      baseRef: str(base.ref),
      changedFiles: num(p.changed_files),
      additions: num(p.additions),
      deletions: num(p.deletions),
      url: str(p.html_url),
    };
  }

  /** The PR as one unified diff. GitHub answers 406 when the diff is too large to render. */
  async getPullDiff(installationId: number, fullName: string, pullNumber: number): Promise<string> {
    this.checkPull(fullName, pullNumber);
    const token = await this.installationToken(installationId);
    const res = await this.send(`${GITHUB_API}/repos/${this.repoPath(fullName)}/pulls/${pullNumber}`, { headers: this.headers(token, "application/vnd.github.diff") });
    if (!res.ok) throw errorFromStatus(res.status, res.headers.get("x-ratelimit-remaining"));
    if (Number(res.headers.get("content-length") ?? 0) > MAX_DIFF_BYTES) throw new GithubError("too_large", res.status);
    const text = await res.text();
    if (text.length > MAX_DIFF_BYTES) throw new GithubError("too_large", res.status);
    return text;
  }

  /**
   * Exchanges the OAuth `code` from the connect/install redirect for a user token, reads who the user is
   * and which installations of THIS app they can access, then drops the token. The installation_id in the
   * redirect URL is never trusted: only what GitHub lists for the user's own token counts.
   */
  async userInstallations(code: string): Promise<{ userLogin: string; installations: InstallationInfo[] }> {
    const tokenRes = await this.send(`${GITHUB_WEB}/login/oauth/access_token`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "code-review-platform" },
      body: JSON.stringify({ client_id: this.config.clientId, client_secret: this.config.clientSecret, code }),
    });
    const userToken = str(asObj(await this.json(tokenRes)).access_token);
    if (!userToken) throw new GithubError("auth", tokenRes.status);

    const userRes = await this.send(`${GITHUB_API}/user`, { headers: this.headers(userToken) });
    const userLogin = str(asObj(await this.json(userRes)).login);
    const listRes = await this.send(`${GITHUB_API}/user/installations?per_page=100`, { headers: this.headers(userToken) });
    const list = asObj(await this.json(listRes)).installations;
    if (!userLogin || !Array.isArray(list)) throw new GithubError("malformed_response");
    const installations = list
      .map(asObj)
      .filter((i) => num(i.id) > 0)
      .map((i) => ({ id: num(i.id), accountLogin: str(asObj(i.account).login), accountType: str(asObj(i.account).type) }));
    return { userLogin, installations };
  }
}
