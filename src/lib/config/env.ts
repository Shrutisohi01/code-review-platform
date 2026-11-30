/**
 * Startup/deploy configuration check. Reports variable NAMES and problems only, never values.
 * `required` problems make a production deployment unsafe or non-functional; `warnings` are optional features.
 */
export interface EnvReport {
  ok: boolean;
  required: string[];
  warnings: string[];
}

const set = (env: Record<string, string | undefined>, k: string) => !!env[k]?.trim();

export function checkEnv(env: Record<string, string | undefined> = process.env): EnvReport {
  const required: string[] = [];
  const warnings: string[] = [];

  for (const k of ["DATABASE_URL", "AUTH_SECRET", "AUTH_GITHUB_ID", "AUTH_GITHUB_SECRET"]) if (!set(env, k)) required.push(`${k} is not set`);
  if (set(env, "AUTH_SECRET") && env.AUTH_SECRET!.length < 32) required.push("AUTH_SECRET is shorter than 32 characters");
  if (set(env, "DATABASE_URL") && !/^postgres(ql)?:\/\//.test(env.DATABASE_URL!)) required.push("DATABASE_URL is not a postgres:// URL");
  if (set(env, "DATABASE_URL") && /sslmode=disable/.test(env.DATABASE_URL!)) required.push("DATABASE_URL disables TLS (sslmode=disable)");
  if (env.NODE_ENV === "production" && !set(env, "AUTH_URL") && !set(env, "AUTH_TRUST_HOST")) required.push("behind a proxy set AUTH_URL (or AUTH_TRUST_HOST=true) so sign-in callbacks use the public address");

  if (!set(env, "JEV_AI_API_KEY")) warnings.push("JEV_AI_API_KEY is not set: reviews run on the mock engine");
  if (!set(env, "DIRECT_URL")) warnings.push("DIRECT_URL is not set: `prisma migrate deploy` needs the direct (non-pooled) connection");
  if (!set(env, "ANTHROPIC_API_KEY")) warnings.push("ANTHROPIC_API_KEY is not set: Standard and Thorough modes and comment publishing are unavailable");

  const gh = ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY_BASE64"];
  const ghSet = gh.filter((k) => set(env, k));
  if (ghSet.length > 0 && ghSet.length < gh.length) required.push(`GitHub App is partly configured (missing: ${gh.filter((k) => !set(env, k)).join(", ")})`);
  if (ghSet.length === 0) warnings.push("GitHub App is not configured: pull request review is unavailable");
  if (env.GITHUB_PUBLISH_ENABLED === "true" && !set(env, "ANTHROPIC_API_KEY")) warnings.push("GITHUB_PUBLISH_ENABLED is true but there is no Anthropic key, so nothing can be published");

  return { ok: required.length === 0, required, warnings };
}
