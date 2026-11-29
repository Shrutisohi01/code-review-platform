import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { executeReview, reviewErrorResponse, tooManyRequests } from "@/lib/reviews/run";
import { rateLimitedDb } from "@/lib/security/usage";
import { reviewInput } from "@/lib/validation/review-input";

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in to run reviews." }, { status: 401 });

  if (await rateLimitedDb(user.id, "request", 10)) return NextResponse.json({ error: "Too many reviews. Try again in a minute." }, { status: 429 });

  const parsed = reviewInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 422 });
  }
  if (parsed.data.analysis === "thorough" && (await rateLimitedDb(user.id, "thorough", 3))) {
    return NextResponse.json({ error: "Too many thorough reviews. Try again in a minute." }, { status: 429 });
  }
  try {
    return NextResponse.json(await executeReview(user.id, parsed.data));
  } catch (e) {
    return reviewErrorResponse(e);
  }
}
