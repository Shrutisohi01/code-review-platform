"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

interface Capabilities {
  jevConfigured: boolean;
  claude: { available: boolean };
}

/** Starts a read-only review of one pull request, then opens the saved review. */
export function ReviewPullButton({ installationId, repo, pull }: { installationId: number; repo: string; pull: number }) {
  const router = useRouter();
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [analysis, setAnalysis] = useState<"jev_only" | "standard">("jev_only");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/review/capabilities").then((r) => r.json()).then(setCaps).catch(() => setCaps(null));
  }, []);
  const standardOk = !!caps?.claude.available && !!caps.jevConfigured;

  async function run() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/github/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ installationId, repo, pull, analysis }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Review failed.");
      router.push(data.review_id ? `/history/${data.review_id}` : "/history");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Review failed.");
      setBusy(false);
    }
  }

  return (
    <span className="flex flex-wrap items-center gap-2">
      {standardOk && (
        <select aria-label="Analysis mode" value={analysis} onChange={(e) => setAnalysis(e.target.value as "jev_only" | "standard")} className="panel px-2 py-1 text-xs">
          <option value="jev_only">JEV only</option>
          <option value="standard">Standard (JEV + Claude)</option>
        </select>
      )}
      <button type="button" onClick={run} disabled={busy} className="panel px-3 py-1 text-xs">{busy ? "Reviewing…" : "Review"}</button>
      {error && <span role="alert" className="text-xs text-red-500">{error}</span>}
    </span>
  );
}
