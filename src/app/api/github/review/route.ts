import { NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { GithubError, githubConfigured, prepareDiff } from "@/lib/github";
import { githubClient, ownsInstallation } from "@/lib/github/server";
import { FOCUSES, analysisMode } from "@/lib/review/types";
import { executeReview, reviewErrorResponse } from "@/lib/reviews/run";
import { rateLimitedDb } from "@/lib/security/usage";

const body = z.object({
  installationId: z.number().int().positive(),
  repo: z.string().max(201),
  pull: z.number().int().positive(),
  focus: z.enum(FOCUSES as [string, ...string[]]).default("general"),
  // Thorough sends the whole PR to Anthropic and needs its own confirmation flow, so PRs offer jev_only and standard.
  analysis: analysisMode.refine((m) => m !== "thorough", "Thorough mode is not available for pull requests yet.").default("jev_only"),
});

/** Reviews one open pull request's diff (read-only: nothing is written to GitHub). */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in to run reviews." }, { status: 401 });
  if (!githubConfigured()) return NextResponse.json({ error: new GithubError("config").message }, { status: 503 });
  if (await rateLimitedDb(user.id, "request", 10)) return NextResponse.json({ error: "Too many reviews. Try again in a minute." }, { status: 429 });

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 422 });
  const { installationId, repo, pull, focus, analysis } = parsed.data;

  // The installation must be one this user linked. The installation token itself only reaches that installation's repos.
  if (!(await ownsInstallation(user.id, installationId))) return NextResponse.json({ error: "That GitHub connection was not found." }, { status: 404 });

  try {
    const gh = githubClient();
    const pr = await gh.getPull(installationId, repo, pull);
    const prepared = prepareDiff(await gh.getPullDiff(installationId, repo, pull));
    if (!prepared.diff) {
      const why = prepared.skipped.map((s) => `${s.path} (${s.reason})`).join("; ");
      return NextResponse.json({ error: `Nothing in this pull request can be reviewed.${why ? ` Skipped: ${why}.` : ""}` }, { status: 422 });
    }
    const result = await executeReview(
      user.id,
      { mode: "diff", diff: prepared.diff, focus, analysis },
      {
        github: { repo, pr: pr.number, headSha: pr.headSha, baseSha: pr.baseSha },
        notReviewed: prepared.skipped.map((s) => `${s.path} (${s.reason})`),
      },
    );
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof GithubError) {
      const status = e.kind === "not_found" || e.kind === "forbidden" ? 404 : e.kind === "rate_limited" ? 429 : e.kind === "too_large" || e.kind === "invalid" ? 422 : 502;
      return NextResponse.json({ error: e.message }, { status });
    }
    return reviewErrorResponse(e);
  }
}
