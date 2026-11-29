import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { GITHUB_WEB, githubConfigured, loadGithubConfig } from "@/lib/github";
import { STATE_COOKIE } from "@/lib/github/server";

/**
 * Starts linking GitHub. flow=authorize reads which installations the user already has;
 * flow=install sends them to install the app first. Both come back to /api/github/callback with a code.
 */
export async function GET(req: Request) {
  const user = await currentUser();
  const origin = process.env.AUTH_URL?.replace(/\/$/, "") ?? new URL(req.url).origin;
  if (!user) return NextResponse.redirect(`${origin}/signin`);
  if (!githubConfigured()) return NextResponse.redirect(`${origin}/github?error=not_configured`);

  const config = loadGithubConfig();
  const state = randomBytes(24).toString("hex");
  const flow = new URL(req.url).searchParams.get("flow");
  const target =
    flow === "install"
      ? `${GITHUB_WEB}/apps/${config.slug}/installations/new?state=${state}`
      : `${GITHUB_WEB}/login/oauth/authorize?client_id=${encodeURIComponent(config.clientId)}&redirect_uri=${encodeURIComponent(`${origin}/api/github/callback`)}&state=${state}`;

  const res = NextResponse.redirect(target);
  // Binds the round trip to this browser: the callback only accepts the state it set here.
  res.cookies.set(STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/github", maxAge: 600 });
  return res;
}
