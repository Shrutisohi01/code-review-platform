/**
 * Integration check: one user must not be able to read, change, delete, replay or export another
 * user's data. Runs against the database in DATABASE_URL using two throwaway users that it creates
 * and always removes. No provider (JEV, Anthropic, GitHub) is called.
 *   npm run check:isolation
 */
import { db } from "../src/lib/db";
import { ownsInstallation } from "../src/lib/github/server";
import { runDeduped } from "../src/lib/reviews/dedupe";
import { deleteReview, exportAccount, getReview, listReviews, setFindingStatus } from "../src/lib/reviews/store";
import { reviewResult } from "../src/lib/review/types";

const p = db();
const tag = `isolation-check-${Date.now()}`;
const failures: string[] = [];
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failures.push(name);
};

const result = reviewResult.parse({
  summary: "s", overall_assessment: null, status: "complete", provider: "jev", model: "m", findings: [], positive_observations: [], limitations: [], files: [],
});

let a = "";
let b = "";
try {
  a = (await p.user.create({ data: { email: `${tag}-a@example.invalid`, name: "isolation A" } })).id;
  b = (await p.user.create({ data: { email: `${tag}-b@example.invalid`, name: "isolation B" } })).id;
  const rev = await p.review.create({
    data: { userId: b, mode: "paste", analysis: "jev_only", focus: "general", filename: "secret-b.ts", inputBytes: 6, source: "B-ONLY-CODE", status: "complete", provider: "jev", inputHash: tag, result: result as object },
  });
  await p.findingState.create({ data: { reviewId: rev.id, findingId: "f1", status: "RESOLVED" } });
  await p.githubInstallation.create({ data: { userId: b, installationId: 2_000_000_000 + (Date.now() % 1_000_000), accountLogin: "isolation-b", accountType: "User" } });
  const inst = (await p.githubInstallation.findFirstOrThrow({ where: { userId: b } })).installationId;

  check("A cannot read B's review", (await getReview(a, rev.id)) === null);
  check("B can read B's review", (await getReview(b, rev.id)) !== null);
  check("A's history does not list B's review", (await listReviews(a, { q: "secret-b" })).length === 0);
  check("A cannot change B's finding state", (await setFindingStatus(a, rev.id, "f1", "IGNORED")) === false);
  check("B's finding state is unchanged", (await p.findingState.findFirstOrThrow({ where: { reviewId: rev.id } })).status === "RESOLVED");
  check("A cannot delete B's review", (await deleteReview(a, rev.id)) === false && (await p.review.count({ where: { id: rev.id } })) === 1);
  check("A does not own B's GitHub installation", (await ownsInstallation(a, inst)) === false);
  check("B owns B's GitHub installation", (await ownsInstallation(b, inst)) === true);

  const exported = JSON.stringify(await exportAccount(a));
  check("A's export contains none of B's data", !exported.includes("B-ONLY-CODE") && !exported.includes("secret-b.ts") && !exported.includes("isolation-b"));
  check("B's export contains B's data", JSON.stringify(await exportAccount(b)).includes("B-ONLY-CODE"));

  let ran = false;
  const out = await runDeduped(a, tag, async () => { ran = true; return result; }, { replayTtlMs: 600_000 });
  check("A's identical submission is not replayed from B's stored review", ran && out.cached !== true);
} finally {
  // Always clean up; cascades remove reviews, finding states, installations, locks.
  for (const id of [a, b].filter(Boolean)) await p.user.deleteMany({ where: { id } });
  const left = await p.user.count({ where: { email: { startsWith: tag } } });
  check("throwaway users removed", left === 0);
}

console.log(failures.length ? `\n${failures.length} check(s) FAILED` : "\nAll isolation checks passed");
process.exit(failures.length ? 1 : 0);
