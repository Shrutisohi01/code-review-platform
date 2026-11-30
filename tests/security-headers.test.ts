import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STATIC_SECURITY_HEADERS, buildCsp, newNonce } from "@/lib/security/csp";

describe("buildCsp", () => {
  it("allows scripts only by nonce and never unsafe-inline or unsafe-eval in production", () => {
    const csp = buildCsp("abc");
    const script = csp.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toContain("'nonce-abc'");
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("unsafe-inline");
    expect(script).not.toContain("unsafe-eval");
    expect(csp).toContain("upgrade-insecure-requests");
  });
  it("adds unsafe-eval and websockets only in development", () => {
    const dev = buildCsp("abc", { dev: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("ws:");
    expect(dev).not.toContain("upgrade-insecure-requests");
    expect(buildCsp("abc")).not.toContain("ws:");
  });
  it("blocks framing, plugins and base-tag injection, and limits form posts", () => {
    const csp = buildCsp("abc");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self' https://github.com");
    expect(csp).toContain("default-src 'self'");
  });
  it("lets the editor load its stylesheet and font from the CDN, and nothing else external", () => {
    const csp = buildCsp("abc");
    for (const d of ["style-src", "font-src", "connect-src"]) expect(csp.split("; ").find((x) => x.startsWith(d))).toContain("https://cdn.jsdelivr.net");
    expect(csp.match(/https?:\/\/[^\s;]+/g)?.filter((u) => !u.includes("jsdelivr") && !u.includes("github.com"))).toEqual([]);
  });
  it("uses a fresh nonce each time", () => {
    expect(newNonce()).not.toBe(newNonce());
  });
});

describe("static headers", () => {
  it("includes the expected protections", () => {
    const keys = STATIC_SECURITY_HEADERS.map((h) => h.key);
    for (const k of ["X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Permissions-Policy", "Strict-Transport-Security"]) expect(keys).toContain(k);
  });
  it("next.config.mjs repeats the same values (it cannot import TypeScript)", () => {
    const cfg = readFileSync("next.config.mjs", "utf8");
    for (const h of STATIC_SECURITY_HEADERS) {
      expect(cfg).toContain(`"${h.key}"`);
      expect(cfg).toContain(h.value);
    }
  });
});
