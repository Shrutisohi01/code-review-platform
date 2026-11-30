"use client";

import { useEffect, useState } from "react";

interface PreviewComment {
  findingId: string;
  path: string;
  line: number;
  startLine: number | null;
  body: string;
  taken: boolean;
}
interface Publication {
  id: string;
  status: string;
  commentCount: number;
  githubUrl: string | null;
  createdAt: string;
}
interface Preview {
  enabled: boolean;
  fresh: string | null;
  limit: number;
  comments: PreviewComment[];
  ineligible: { findingId: string; title: string; reason: string }[];
  publications: Publication[];
}

/** Lets the owner choose findings, edit the text, and approve posting them to the pull request. Nothing is pre-selected. */
export function PublishPanel({ reviewId, headSha }: { reviewId: string; headSha: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ posted: number; url: string | null } | null>(null);
  const [open, setOpen] = useState(false);

  async function load() {
    setError(null);
    try {
      const res = await fetch(`/api/reviews/${reviewId}/publish`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not load the preview.");
      setPreview(data);
      setSelected(new Set());
      setApproved(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the preview.");
    }
  }

  function toggle(id: string) {
    setApproved(false);
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function post() {
    if (busy || !approved || selected.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      const picked = [...selected];
      const body = { findingIds: picked, edits: Object.fromEntries(picked.filter((id) => edits[id]?.trim()).map((id) => [id, edits[id]])), headSha, approved: true };
      const res = await fetch(`/api/reviews/${reviewId}/publish`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Posting failed.");
      setDone({ posted: data.posted, url: data.url });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Posting failed.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (open && !preview) void load();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open)
    return (
      <button type="button" className="panel mb-4 px-3 py-1 text-sm" onClick={() => setOpen(true)}>
        Post findings to the pull request…
      </button>
    );

  const postable = preview?.comments.filter((c) => !c.taken) ?? [];
  const canPost = !!preview?.enabled && !preview.fresh && selected.size > 0 && selected.size <= preview.limit && approved && !busy;

  return (
    <section className="panel mb-4 space-y-3 p-4" aria-label="Publish to GitHub">
      <div className="flex items-center gap-2">
        <h2 className="font-semibold">Post to the pull request</h2>
        <button type="button" className="muted ml-auto text-xs underline" onClick={() => void load()}>Reload preview</button>
        <button type="button" className="muted text-xs underline" onClick={() => setOpen(false)}>Close</button>
      </div>
      <p className="muted text-xs">
        Choose the findings to post. Nothing is selected by default and nothing is posted until you tick the approval box and press Post. Comments are posted as one review of type comment (never approve or request changes) and say they are automated.
      </p>
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      {!preview && !error && <p className="muted text-sm">Loading preview…</p>}
      {preview && (
        <>
          {!preview.enabled && <p className="text-sm">Posting is turned off on this server (preview only).</p>}
          {preview.fresh && <p role="alert" className="text-sm text-red-500">Posting is blocked: {preview.fresh}.</p>}
          {postable.length === 0 && <p className="muted text-sm">No findings can be posted as inline comments.</p>}
          <ul className="space-y-3">
            {preview.comments.map((c) => (
              <li key={c.findingId} className="rounded border p-3">
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" disabled={c.taken || !preview.enabled} checked={selected.has(c.findingId)} onChange={() => toggle(c.findingId)} className="mt-1" />
                  <span>
                    <code>{c.path}:{c.startLine ? `${c.startLine}-` : ""}{c.line}</code>
                    {c.taken && <span className="muted"> (already posted or locked)</span>}
                  </span>
                </label>
                <textarea
                  aria-label={`Comment text for ${c.path} line ${c.line}`}
                  className="mt-2 w-full rounded border bg-transparent p-2 font-mono text-xs"
                  rows={6}
                  disabled={c.taken}
                  value={edits[c.findingId] ?? c.body.split("\n\n_Automated")[0] ?? ""}
                  onChange={(e) => { setApproved(false); setEdits((m) => ({ ...m, [c.findingId]: e.target.value })); }}
                />
                <p className="muted mt-1 text-xs">The automated-review notice and a hidden marker are always appended.</p>
              </li>
            ))}
          </ul>
          {preview.ineligible.length > 0 && (
            <details className="text-xs">
              <summary className="muted cursor-pointer">{preview.ineligible.length} finding(s) cannot be posted</summary>
              <ul className="mt-1 list-disc pl-5">
                {preview.ineligible.map((i) => <li key={i.findingId}>{i.title}: {i.reason}</li>)}
              </ul>
            </details>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={approved} disabled={selected.size === 0} onChange={(e) => setApproved(e.target.checked)} className="mt-1" />
            I have read these {selected.size} comment(s) and approve posting them publicly to this pull request.
          </label>
          <button type="button" className="panel px-3 py-1 text-sm" disabled={!canPost} onClick={post}>
            {busy ? "Posting…" : `Post ${selected.size} comment${selected.size === 1 ? "" : "s"}`}
          </button>
          {done && <p className="text-sm">Posted {done.posted} comment(s). {done.url && <a className="underline" href={done.url} target="_blank" rel="noreferrer noopener">Open on GitHub</a>}</p>}
          {preview.publications.length > 0 && (
            <details className="text-xs">
              <summary className="muted cursor-pointer">Publish history ({preview.publications.length})</summary>
              <ul className="mt-1 list-disc pl-5">
                {preview.publications.map((p) => <li key={p.id}>{new Date(p.createdAt).toISOString().slice(0, 16).replace("T", " ")} UTC: {p.status}, {p.commentCount} comment(s)</li>)}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
