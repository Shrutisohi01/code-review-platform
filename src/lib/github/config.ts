export class GithubConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubConfigError";
  }
}

export const GITHUB_API = "https://api.github.com";
export const GITHUB_WEB = "https://github.com";

export interface GithubConfig {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
}

function readPrivateKey(env: Record<string, string | undefined>): string {
  const b64 = env.GITHUB_APP_PRIVATE_KEY_BASE64?.trim();
  const raw = b64 ? Buffer.from(b64, "base64").toString("utf8") : env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  if (!raw) throw new GithubConfigError("GITHUB_APP_PRIVATE_KEY_BASE64 is not set.");
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw)) throw new GithubConfigError("The GitHub App private key is not a PEM private key.");
  return raw;
}

/** Reads the GitHub App settings. Server-side only: the private key and client secret never reach the browser. */
export function loadGithubConfig(env: Record<string, string | undefined> = process.env): GithubConfig {
  const need = (k: string) => {
    const v = env[k]?.trim();
    if (!v) throw new GithubConfigError(`${k} is not set.`);
    return v;
  };
  const slug = need("GITHUB_APP_SLUG");
  if (!/^[A-Za-z0-9-]+$/.test(slug)) throw new GithubConfigError("GITHUB_APP_SLUG must be the app's URL name (letters, digits, dashes).");
  const appId = need("GITHUB_APP_ID");
  if (!/^\d+$/.test(appId)) throw new GithubConfigError("GITHUB_APP_ID must be numeric.");
  return { appId, slug, clientId: need("GITHUB_APP_CLIENT_ID"), clientSecret: need("GITHUB_APP_CLIENT_SECRET"), privateKey: readPrivateKey(env) };
}

export function githubConfigured(env: Record<string, string | undefined> = process.env): boolean {
  try {
    loadGithubConfig(env);
    return true;
  } catch {
    return false;
  }
}
