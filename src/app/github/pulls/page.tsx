import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ReviewPullButton } from "@/components/review-pull-button";
import { UserBar } from "@/components/user-bar";
import { currentUser } from "@/lib/auth";
import { GithubError, githubConfigured } from "@/lib/github";
import { githubClient, ownsInstallation } from "@/lib/github/server";

export default async function PullsPage({ searchParams }: { searchParams: Promise<{ i?: string; repo?: string }> }) {
  const user = await currentUser();
  if (!user) redirect("/signin");
  const { i, repo = "" } = await searchParams;
  const installationId = Number(i);
  if (!githubConfigured() || !Number.isInteger(installationId) || !(await ownsInstallation(user.id, installationId))) notFound();

  let pulls: Awaited<ReturnType<ReturnType<typeof githubClient>["listOpenPulls"]>> = [];
  let failed: string | null = null;
  try {
    pulls = await githubClient().listOpenPulls(installationId, repo);
  } catch (e) {
    if (e instanceof GithubError && e.kind === "invalid") notFound();
    failed = e instanceof GithubError ? e.message : "Could not load pull requests.";
  }

  return (
    <main className="mx-auto max-w-4xl px-4 py-6">
      <UserBar user={user} />
      <p className="mb-2 text-sm"><Link href="/github" className="underline">GitHub</Link> / {repo}</p>
      <h1 className="mb-4 text-xl font-semibold">Open pull requests</h1>
      {failed && <p role="alert" className="panel p-3 text-sm text-red-500">{failed}</p>}
      {!failed && pulls.length === 0 && <p className="panel p-4 text-center text-sm muted">No open pull requests.</p>}
      <ul className="panel divide-y">
        {pulls.map((p) => (
          <li key={p.number} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm">
            <span className="font-medium">#{p.number} {p.title}</span>
            {p.draft && <span className="muted text-xs">draft</span>}
            <span className="muted text-xs">{p.author ? `by ${p.author}` : ""}</span>
            <span className="ml-auto"><ReviewPullButton installationId={installationId} repo={repo} pull={p.number} /></span>
          </li>
        ))}
      </ul>
    </main>
  );
}
