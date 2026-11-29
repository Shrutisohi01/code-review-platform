import { createSign } from "node:crypto";

const b64url = (v: Buffer | string) => Buffer.from(v).toString("base64url");

/** App JWT (RS256). GitHub allows at most 10 minutes; the issued-at is backdated 60 s for clock skew. */
export function createAppJwt(appId: string, privateKey: string, nowMs = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId }));
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey);
  return `${head}.${body}.${b64url(sig)}`;
}
