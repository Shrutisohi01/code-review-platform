import { describe, expect, it } from "vitest";
import { checkEnv } from "@/lib/config/env";

const good = {
  DATABASE_URL: "postgresql://u:p@h/db?sslmode=require", DIRECT_URL: "postgresql://u:p@h/db", AUTH_SECRET: "x".repeat(32),
  AUTH_GITHUB_ID: "i", AUTH_GITHUB_SECRET: "s", JEV_AI_API_KEY: "k", ANTHROPIC_API_KEY: "a", AUTH_URL: "https://app.example.com", NODE_ENV: "production",
  GITHUB_APP_ID: "1", GITHUB_APP_SLUG: "a", GITHUB_APP_CLIENT_ID: "c", GITHUB_APP_CLIENT_SECRET: "s", GITHUB_APP_PRIVATE_KEY_BASE64: "k",
};

describe("checkEnv", () => {
  it("accepts a complete production configuration with no warnings", () => {
    expect(checkEnv(good)).toEqual({ ok: true, required: [], warnings: [] });
  });
  it("reports missing required variables by name", () => {
    const r = checkEnv({});
    expect(r.ok).toBe(false);
    expect(r.required.join(" ")).toContain("DATABASE_URL");
    expect(r.required.join(" ")).toContain("AUTH_SECRET");
  });
  it("rejects a short secret, a non-postgres URL and disabled TLS, without echoing values", () => {
    const r = checkEnv({ ...good, AUTH_SECRET: "short-secret", DATABASE_URL: "mysql://u:hunter2@h/db" });
    expect(r.ok).toBe(false);
    expect(r.required.join(" ")).toContain("shorter than 32");
    expect(r.required.join(" ")).toContain("not a postgres");
    expect(JSON.stringify(r)).not.toContain("hunter2");
    expect(JSON.stringify(r)).not.toContain("short-secret");
    expect(checkEnv({ ...good, DATABASE_URL: "postgres://u:p@h/db?sslmode=disable" }).ok).toBe(false);
  });
  it("requires a public auth address in production only", () => {
    expect(checkEnv({ ...good, AUTH_URL: undefined }).ok).toBe(false);
    expect(checkEnv({ ...good, AUTH_URL: undefined, AUTH_TRUST_HOST: "true" }).ok).toBe(true);
    expect(checkEnv({ ...good, AUTH_URL: undefined, NODE_ENV: "development" }).ok).toBe(true);
  });
  it("treats a half-configured GitHub App as an error and a missing one as a warning", () => {
    expect(checkEnv({ ...good, GITHUB_APP_ID: undefined }).ok).toBe(false);
    const none = checkEnv({ ...good, GITHUB_APP_ID: undefined, GITHUB_APP_SLUG: undefined, GITHUB_APP_CLIENT_ID: undefined, GITHUB_APP_CLIENT_SECRET: undefined, GITHUB_APP_PRIVATE_KEY_BASE64: undefined });
    expect(none.ok).toBe(true);
    expect(none.warnings.join(" ")).toContain("GitHub App is not configured");
  });
  it("warns that publishing cannot work without an Anthropic key", () => {
    const r = checkEnv({ ...good, ANTHROPIC_API_KEY: undefined, GITHUB_PUBLISH_ENABLED: "true" });
    expect(r.warnings.join(" ")).toContain("nothing can be published");
  });
});
