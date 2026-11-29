import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { UserBar } from "@/components/user-bar";
import { currentUser } from "@/lib/auth";
import { deleteAccount } from "@/lib/reviews/store";

const CONFIRM_WORD = "DELETE";
// Auth.js session cookie names (plain over http in development, __Secure- prefixed over https).
const SESSION_COOKIES = ["authjs.session-token", "__Secure-authjs.session-token"];

async function deleteMyAccount(formData: FormData) {
  "use server";
  // Re-check the session here: a server action is a public endpoint, the page check is not enough.
  const user = await currentUser();
  if (!user) redirect("/signin");
  if (formData.get("confirm") !== CONFIRM_WORD) redirect("/account?error=confirm");
  await deleteAccount(user.id);
  // The session row is gone with the user; clear the now-useless cookie too.
  const jar = await cookies();
  for (const name of SESSION_COOKIES) jar.delete(name);
  redirect("/signin?deleted=1");
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await currentUser();
  if (!user) redirect("/signin");
  const { error } = await searchParams;
  return (
    <main className="mx-auto max-w-2xl px-4 py-6">
      <UserBar user={user} />
      <h1 className="mb-4 text-xl font-semibold">Account</h1>
      <section className="panel space-y-2 p-4 text-sm" aria-label="Your data">
        <h2 className="font-medium">What is stored about you</h2>
        <p className="muted">
          Your GitHub name, email and avatar, your sign-in session, every review you ran (including the code you submitted), your resolved/ignored marks, and usage counters used for rate limits, and any GitHub installations you linked.
          Code you submitted was also sent to JEV and, in Standard or Thorough mode, to Anthropic; deleting your account here does not delete anything those providers may hold.
        </p>
      </section>
      <section className="panel mt-4 space-y-2 p-4 text-sm" aria-label="Download your data">
        <h2 className="font-medium">Download your data</h2>
        <p className="muted">A JSON file with your profile, GitHub connections and every review, including the code you submitted. It contains no sign-in tokens.</p>
        <a href="/api/account/export" download className="panel inline-block px-3 py-1.5">Download JSON</a>
      </section>
      <section className="panel mt-4 space-y-3 p-4 text-sm" aria-label="Delete account">
        <h2 className="font-medium text-red-500">Delete account</h2>
        <p className="muted">
          This permanently deletes your account, all stored reviews and submitted code, finding states and usage counters. It cannot be undone. It does not revoke this app in your GitHub settings; you can remove it
          there under Settings → Applications.
        </p>
        <form action={deleteMyAccount} className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2">
            Type {CONFIRM_WORD} to confirm
            <input name="confirm" required pattern={CONFIRM_WORD} autoComplete="off" className="panel px-2 py-1" />
          </label>
          <button type="submit" className="panel px-3 py-1.5 text-red-500">Delete my account</button>
        </form>
        {error === "confirm" && <p role="alert" className="text-xs text-red-500">Type {CONFIRM_WORD} exactly to confirm.</p>}
      </section>
    </main>
  );
}
