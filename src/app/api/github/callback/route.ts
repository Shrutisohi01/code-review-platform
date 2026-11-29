import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { GithubError, personalInstallations } from "@/lib/github";
import { githubClient, STATE_COOKIE } from "@/lib/github/server";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Return point of both the authorize and the install flow. Links the user's own personal installations. */
export async function GET(req: Request) {
  const origin = process.env.AUTH_URL?.replace(/\/$/, "") ?? new URL(req.url).origin;
  const back = (q: string) => {
    const res = NextResponse.redirect(`${origin}/github?${q}`);
    res.cookies.delete({ name: STATE_COOKIE, path: "/api/github" }); // one use only
    return res;
  };

  const user = await currentUser();
  if (!user) return NextResponse.redirect(`${origin}/signin`);

  const url = new URL(req.url);
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const cookie = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1) ?? "";
  if (!code || !state || !cookie || !same(state, cookie)) return back("error=state");

  try {
    const { userLogin, installations } = await githubClient().userInstallations(code);
    const mine = personalInstallations(userLogin, installations);
    for (const i of mine) {
      await db().githubInstallation.upsert({
        where: { userId_installationId: { userId: user.id, installationId: i.id } },
        create: { userId: user.id, installationId: i.id, accountLogin: i.accountLogin, accountType: i.accountType },
        update: { accountLogin: i.accountLogin },
      });
    }
    if (mine.length) return back(`linked=${mine.length}`);
    return back(installations.length ? "error=org_only" : "error=not_installed");
  } catch (e) {
    return back(`error=${e instanceof GithubError ? e.kind : "failed"}`);
  }
}
