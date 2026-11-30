export type GithubErrorKind = "config" | "auth" | "forbidden" | "not_found" | "rate_limited" | "upstream_unavailable" | "too_large" | "invalid" | "malformed_response";

/** Messages are fixed per kind and safe to show: they never contain tokens, GitHub's error text, or code. */
const MESSAGES: Record<GithubErrorKind, string> = {
  config: "GitHub integration is not configured on this server.",
  auth: "GitHub rejected the app's credentials. Check the GitHub App settings.",
  forbidden: "The GitHub App does not have access to that resource.",
  not_found: "That GitHub resource was not found, or the app is not installed for it.",
  rate_limited: "GitHub rate limit reached. Try again shortly.",
  upstream_unavailable: "GitHub is temporarily unavailable.",
  too_large: "That pull request is too large for GitHub to return as one diff.",
  invalid: "The request to GitHub was invalid.",
  malformed_response: "GitHub returned an unexpected response.",
};

export class GithubError extends Error {
  constructor(
    public readonly kind: GithubErrorKind,
    public readonly status?: number,
  ) {
    super(MESSAGES[kind]);
    this.name = "GithubError";
  }
}

export function errorFromStatus(status: number, rateLimitRemaining?: string | null): GithubError {
  if (status === 401) return new GithubError("auth", status);
  if (status === 403 || status === 429) return new GithubError(status === 429 || rateLimitRemaining === "0" ? "rate_limited" : "forbidden", status);
  if (status === 404) return new GithubError("not_found", status);
  if (status === 406 || status === 413) return new GithubError("too_large", status);
  if (status === 422 || status === 400) return new GithubError("invalid", status);
  return new GithubError(status >= 500 ? "upstream_unavailable" : "malformed_response", status);
}

/**
 * After a failed publish request: true when GitHub definitely did not create the review (it answered with a
 * client error), false when it may have (network failure, timeout, 5xx, unreadable answer).
 */
export function definitelyNotApplied(e: GithubError): boolean {
  return e.status !== undefined && e.status >= 400 && e.status < 500;
}
