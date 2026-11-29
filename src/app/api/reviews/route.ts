import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { saveReview } from "@/lib/reviews/store";
import { assertReviewQuota, claudeQuotaFor, loadUsageLimits, QuotaExceededError, rateLimitedDb, recordUsage } from "@/lib/security/usage";
import { Deduper } from "@/lib/review/dedupe";
import { runDeduped, SubmissionBlockedError } from "@/lib/reviews/dedupe";
import { performReview, safeError } from "@/lib/review/service";
import { reviewInput } from "@/lib/validation/review-input";

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in to run reviews." }, { status: 401 });
  const principal = `user:${user.id}`;

  if (await rateLimitedDb(user.id, "request", 10)) return NextResponse.json({ error: "Too many reviews. Try again in a minute." }, { status: 429 });

  const body = await req.json().catch(() => null);
  const parsed = reviewInput.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 422 });
  }
  if (parsed.data.analysis === "thorough" && (await rateLimitedDb(user.id, "thorough", 3))) {
    return NextResponse.json({ error: "Too many thorough reviews. Try again in a minute." }, { status: 429 });
  }
  try {
    const hash = Deduper.key(principal, parsed.data);
    const replayTtlMs = Number(process.env.REVIEW_DEDUPE_TTL_SEC ?? 600) * 1000;
    const result = await runDeduped(user.id, hash, async () => {
      // Replayed (cached) results skip this: they cost nothing and must not use up the quota.
      const limits = loadUsageLimits();
      await assertReviewQuota(user.id, limits);
      await recordUsage(user.id, "review");
      const r = await performReview(parsed.data, { quota: claudeQuotaFor(user.id, limits) });
      // Persist once per real run; replayed (cached) results already carry the id.
      return { ...r, review_id: await saveReview(user.id, parsed.data, r, hash).catch(() => null) };
    }, { replayTtlMs });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof SubmissionBlockedError) return NextResponse.json({ error: e.message }, { status: 409 });
    if (e instanceof QuotaExceededError) return NextResponse.json({ error: e.message }, { status: 429 });
    if (e instanceof Error && e.message.startsWith("No unified diff")) {
      return NextResponse.json({ error: e.message }, { status: 422 });
    }
    const { status, message } = safeError(e);
    return NextResponse.json({ error: message }, { status });
  }
}
