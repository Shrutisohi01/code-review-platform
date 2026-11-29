import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { exportAccount } from "@/lib/reviews/store";

/** Downloads everything stored about the signed-in user as JSON. */
export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const data = await exportAccount(user.id);
  if (!data) return NextResponse.json({ error: "Account not found." }, { status: 404 });
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="code-review-export-${new Date().toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
