import { NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { GithubError, definitelyNotApplied, githubConfigured } from "@/lib/github";
import { MAX_COMMENTS_PER_PUBLICATION, buildDraft, checkFresh, editedBody, reviewPayload, type Draft } from "@/lib/github/publish";
import { githubClient, linkedInstallations } from "@/lib/github/server";
import { AlreadyPublishedError, claimPublication, finishPublication, listPublications } from "@/lib/reviews/publish-store";
import { getReview } from "@/lib/reviews/store";
import { rateLimitedDb } from "@/lib/security/usage";

const publishEnabled = () => process.env.GITHUB_PUBLISH_ENABLED === "true";

const statusFor = (e: GithubError) => (e.kind === "not_found" || e.kind === "forbidden" ? 404 : e.kind === "rate_limited" ? 429 : e.kind === "invalid" ? 422 : 502);

/** Finds which of the user's own linked installations can see this PR. Never trusts a client-supplied id. */
async function load(userId: string, id: string) {
  const review = await getReview(userId, id);
  if (!review?.github?.pr || !review.github.headSha) return { error: NextResponse.json({ error: "This review is not tied to a pull request." }, { status: 404 }) };
  const { repo, pr, headSha } = review.github;
  const gh = githubClient();
  for (const inst of await linkedInstallations(userId)) {
    try {
      const pull = await gh.getPull(inst.installationId, repo, pr);
      const diff = await gh.getPullDiff(inst.installationId, repo, pr);
      return { review, repo, pr, reviewedSha: headSha, installationId: inst.installationId, pull, diff };
    } catch (e) {
      if (e instanceof GithubError && (e.kind === "not_found" || e.kind === "forbidden")) continue;
      throw e;
    }
  }
  return { error: NextResponse.json({ error: "No linked GitHub connection can access this pull request any more." }, { status: 404 }) };
}

/** Preview: what would be posted, and whether it is allowed. Changes nothing anywhere. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  if (!githubConfigured()) return NextResponse.json({ error: new GithubError("config").message }, { status: 503 });
  if (await rateLimitedDb(user.id, "publish_preview", 20)) return NextResponse.json({ error: "Too many requests. Try again in a minute." }, { status: 429 });
  try {
    const ctx = await load(user.id, (await params).id);
    if ("error" in ctx && ctx.error) return ctx.error;
    const c = ctx as Exclude<typeof ctx, { error: unknown }>;
    const fresh = checkFresh(c.reviewedSha, c.pull.headSha, c.pull.state);
    const draft: Draft = buildDraft({ repo: c.repo, pr: c.pr, headSha: c.reviewedSha, reviewId: c.review.id, findings: c.review.result.findings, diff: c.diff });
    const publications = await listPublications(user.id, c.review.id);
    const taken = new Set(publications.filter((p) => p.status === "posted" || p.status === "unknown" || p.status === "claimed").flatMap((p) => p.findingIds));
    return NextResponse.json({
      enabled: publishEnabled(),
      fresh: fresh.ok ? null : fresh.reason,
      limit: MAX_COMMENTS_PER_PUBLICATION,
      comments: draft.comments.map((d) => ({ findingId: d.findingId, path: d.path, line: d.line, startLine: d.startLine, body: d.body, taken: taken.has(d.findingId) })),
      ineligible: draft.ineligible,
      publications,
    });
  } catch (e) {
    if (e instanceof GithubError) return NextResponse.json({ error: e.message }, { status: statusFor(e) });
    return NextResponse.json({ error: "Could not prepare the preview." }, { status: 500 });
  }
}

const postBody = z.object({
  findingIds: z.array(z.string().max(100)).min(1).max(MAX_COMMENTS_PER_PUBLICATION),
  edits: z.record(z.string(), z.string().max(4000)).default({}),
  // The head commit the user saw in the preview. If the PR moved since, nothing is posted.
  headSha: z.string().min(7).max(64),
  approved: z.literal(true),
});

/** Posts the approved comments as ONE review with event COMMENT. Every safety check runs again here. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  if (!publishEnabled()) return NextResponse.json({ error: "Publishing to GitHub is turned off on this server." }, { status: 403 });
  if (!githubConfigured()) return NextResponse.json({ error: new GithubError("config").message }, { status: 503 });
  const parsed = postBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Posting needs an explicit approval and at least one selected comment." }, { status: 422 });
  if (await rateLimitedDb(user.id, "publish", 5, 3_600_000)) return NextResponse.json({ error: "Publish limit reached (5 per hour)." }, { status: 429 });

  try {
    const ctx = await load(user.id, (await params).id);
    if ("error" in ctx && ctx.error) return ctx.error;
    const c = ctx as Exclude<typeof ctx, { error: unknown }>;
    if (parsed.data.headSha !== c.pull.headSha) return NextResponse.json({ error: "The pull request changed since you previewed it. Reload the preview." }, { status: 409 });
    const fresh = checkFresh(c.reviewedSha, c.pull.headSha, c.pull.state);
    if (!fresh.ok) return NextResponse.json({ error: `Not posted: ${fresh.reason}.` }, { status: 409 });

    const findings = c.review.result.findings;
    const draft = buildDraft({ repo: c.repo, pr: c.pr, headSha: c.reviewedSha, reviewId: c.review.id, findings, diff: c.diff });
    const wanted = new Set(parsed.data.findingIds);
    const chosen = draft.comments.filter((d) => wanted.has(d.findingId));
    if (chosen.length !== wanted.size) return NextResponse.json({ error: "One or more selected findings cannot be posted as inline comments." }, { status: 422 });
    for (const d of chosen) {
      const edit = parsed.data.edits[d.findingId]?.trim();
      const f = findings.find((x) => x.id === d.findingId);
      if (edit && f) d.body = editedBody(edit, f, c.review.id);
    }

    let publicationId: string;
    try {
      publicationId = await claimPublication(user.id, c.review.id, c.reviewedSha, chosen.map((d) => ({ findingId: d.findingId, fingerprint: d.fingerprint })));
    } catch (e) {
      if (e instanceof AlreadyPublishedError) return NextResponse.json({ error: e.message, findingIds: e.findingIds }, { status: 409 });
      throw e;
    }

    try {
      const out = await githubClient().createPullReview(c.installationId, c.repo, c.pr, reviewPayload(c.reviewedSha, chosen));
      await finishPublication(publicationId, { status: "posted", githubReviewId: out.id, githubUrl: out.url });
      return NextResponse.json({ publicationId, posted: chosen.length, url: out.url });
    } catch (e) {
      const ge = e instanceof GithubError ? e : null;
      const safe = ge ? definitelyNotApplied(ge) : false;
      await finishPublication(publicationId, { status: safe ? "failed" : "unknown", error: ge?.message ?? "unexpected error" }).catch(() => undefined);
      const message = safe
        ? `GitHub did not accept the comments: ${ge!.message} Nothing was posted; you can try again.`
        : "The request may or may not have reached GitHub. Check the pull request before trying again; these findings are locked to avoid duplicates.";
      return NextResponse.json({ error: message }, { status: safe && ge ? statusFor(ge) : 502 });
    }
  } catch (e) {
    if (e instanceof GithubError) return NextResponse.json({ error: e.message }, { status: statusFor(e) });
    return NextResponse.json({ error: "Could not publish." }, { status: 500 });
  }
}
