import Link from "next/link";
import { redirect } from "next/navigation";
import { UserBar } from "@/components/user-bar";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { GithubError, githubConfigured, loadGithubConfig, type Repo } from "@/lib/github";
import { githubClient, linkedInstallations } from "@/lib/github/server";

const NOTICES: Record<string, string> = {
  state: "The GitHub connection could not be verified (the sign-in state did not match). Start again.",
  not_installed: "The app is not installed on any of your accounts yet. Use \"Install on GitHub\".",
  org_only: "Only installations on your own personal account can be linked for now; organisation installations are not supported yet.",
  not_configured: "GitHub integration is not configured on this server.",
};

async function disconnect(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/signin");
  const id = Number(formData.get("installationId"));
  if (Number.isInteger(id)) await db().githubInstallation.deleteMany({ where: { userId: user.id, installationId: id } });
  redirect("/github");
}

export default async function GithubPage({ searchParams }: { searchParams: Promise<{ error?: string; linked?: string }> }) {
  const user = await currentUser();
  if (!user) redirect("/signin");
  const { error, linked } = await searchParams;
  const configured = githubConfigured();
  const installs = configured ? await linkedInstallations(user.id) : [];

  const repos = await Promise.all(
    installs.map(async (i) => {
      try {
        return { i, repos: await githubClient().listRepos(i.installationId), failed: null as string | null };
      } catch (e) {
        return { i, repos: [] as Repo[], failed: e instanceof GithubError ? e.message : "Could not load repositories." };
      }
    }),
  );

  return (
    <main className="mx-auto max-w-4xl px-4 py-6">
      <UserBar user={user} />
      <h1 className="mb-1 text-xl font-semibold">GitHub</h1>
      <p className="muted mb-4 text-sm">
        Review the diff of an open pull request. Access is read-only (pull requests and metadata): this app never comments on, edits or merges anything. The pull request's code is sent to JEV (and to Anthropic in Standard mode) just like pasted code, and the diff you review is saved to your history.
      </p>
      {linked && <p role="status" className="panel mb-3 p-2 text-sm">Linked {linked} installation{linked === "1" ? "" : "s"}.</p>}
      {error && <p role="alert" className="panel mb-3 p-2 text-sm text-red-500">{NOTICES[error] ?? "Connecting to GitHub failed. Try again."}</p>}

      {!configured ? (
        <p className="panel p-4 text-sm">GitHub integration is not configured on this server (see the README, section 18).</p>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap gap-2 text-sm">
            <Link href="/api/github/connect?flow=install" prefetch={false} className="panel px-3 py-1.5">Install on GitHub</Link>
            <Link href="/api/github/connect?flow=authorize" prefetch={false} className="panel px-3 py-1.5">Refresh connection</Link>
            <a href={`https://github.com/apps/${loadGithubConfig().slug}`} className="muted self-center text-xs underline" rel="noreferrer">App page on GitHub</a>
          </div>
          {repos.length === 0 && <p className="panel p-4 text-sm muted">No GitHub account is connected yet. Install the app, then come back here.</p>}
          {repos.map(({ i, repos: list, failed }) => (
            <section key={i.installationId} className="panel mb-4 p-4" aria-label={`Installation ${i.accountLogin}`}>
              <div className="mb-2 flex items-center gap-3">
                <h2 className="font-medium">{i.accountLogin}</h2>
                <form action={disconnect} className="ml-auto">
                  <input type="hidden" name="installationId" value={i.installationId} />
                  <button type="submit" className="panel px-2 py-1 text-xs" title="Removes the link in this app. To fully uninstall, remove the app in your GitHub settings.">Disconnect</button>
                </form>
              </div>
              {failed && <p role="alert" className="text-sm text-red-500">{failed}</p>}
              {!failed && list.length === 0 && <p className="text-sm muted">The app has no repositories selected for this installation.</p>}
              <ul className="divide-y text-sm">
                {list.map((r) => (
                  <li key={r.id}>
                    <Link href={`/github/pulls?i=${i.installationId}&repo=${encodeURIComponent(r.fullName)}`} className="flex items-center gap-2 py-2">
                      <span>{r.fullName}</span>
                      {r.private && <span className="muted text-xs">private</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
