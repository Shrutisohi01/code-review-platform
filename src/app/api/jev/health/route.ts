import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { JevClient, JevError, loadJevConfig } from "@/lib/jev";

/** Model-list check only (no inference). Never returns credentials. */
export async function GET() {
  // Reveals the provider endpoint and model and spends a provider call, so it is for signed-in users only.
  if (!(await currentUser())) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  try {
    const cfg = loadJevConfig();
    const ok = await new JevClient(cfg).isModelAvailable();
    return NextResponse.json({ destination: cfg.baseUrl, model: cfg.model, modelAvailable: ok });
  } catch (e) {
    const message = e instanceof JevError ? e.message : "Health check failed.";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
