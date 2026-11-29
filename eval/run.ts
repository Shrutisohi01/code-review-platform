/**
 * Quality evaluation runner. Sends the labelled cases in eval/dataset.ts through the app's real review
 * pipeline (runReview with the JEV provider), records JEV's raw probabilities, and scores them.
 *
 *   npm run eval:quality -- --dry-run                       plan only: no key, no network, no cost
 *   npm run eval:quality -- --yes --only id1,id2            billable: just those cases
 *   npm run eval:quality -- --yes                           billable: every case
 *   npm run eval:quality -- --rescore eval/results/x.json   re-score saved answers: no network, no cost
 *
 * Billable runs need --yes, stop after --max-calls requests (default 40) or --max-credits, write results
 * after every case, and can continue a partial file with --resume.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { JevClient, JevError, loadJevConfig } from "../src/lib/jev";
import type { DecisionRequest } from "../src/lib/jev";
import { categoriesFor, regionsFor, runReview, type DecisionProvider } from "../src/lib/review/engine";
import { sourceFromCode } from "../src/lib/review/sources";
import { DATASET } from "./dataset";
import type { Case, Category } from "./loader";
import { buildObservations, renderReport, summarize, type RawAnswer, type Region } from "./score";

interface CaseRecord {
  id: string;
  codeSha: string;
  regions: Region[];
  answers: Record<string, RawAnswer>;
  model: string | null;
  billing: { runId?: string; creditsCharged?: string; creditsRemaining?: string } | null;
  inputTokens: number | null;
  flaggedByPipeline: number;
  error?: string;
}

interface Results {
  startedAt: string;
  rule: string;
  cases: CaseRecord[];
}

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const CATS = categoriesFor("general") as Category[];

function plan(cases: Case[]) {
  return cases.map((c) => {
    const regions = regionsFor(sourceFromCode(c.path, c.code));
    return { c, regions, questions: regions.length * CATS.length };
  });
}

function score(results: Results, outMd?: string) {
  const byId = new Map(DATASET.map((c) => [c.id, c]));
  const obs = [];
  const failed: string[] = [];
  let credits = 0;
  let creditsSeen = false;
  let tokens = 0;
  let model: string | null = null;
  for (const r of results.cases) {
    const c = byId.get(r.id);
    if (!c) throw new Error(`case ${r.id} is not in the dataset any more`);
    if (r.codeSha !== sha(c.code)) throw new Error(`case ${r.id}: code changed since it was run; re-run it instead of rescoring`);
    if (r.error) { failed.push(r.id); continue; }
    model = r.model ?? model;
    obs.push(...buildObservations(c, r.regions, CATS, r.answers));
    const n = Number(r.billing?.creditsCharged);
    if (Number.isFinite(n)) { credits += n; creditsSeen = true; }
    tokens += r.inputTokens ?? 0;
  }
  const summary = summarize(obs);
  const report = renderReport(summary, { model, startedAt: results.startedAt, cases: results.cases.length - failed.length, requests: results.cases.length, creditsCharged: creditsSeen ? credits : null, inputTokens: tokens || null, failedCases: failed });
  if (outMd) writeFileSync(outMd, report);
  console.log(report);
  return summary;
}

async function main() {
  const rescore = opt("--rescore");
  if (rescore) {
    score(JSON.parse(readFileSync(rescore, "utf8")) as Results, rescore.replace(/\.json$/, ".md"));
    return;
  }

  const only = opt("--only")?.split(",").map((s) => s.trim()).filter(Boolean);
  const selected = only ? DATASET.filter((c) => only.includes(c.id)) : DATASET;
  if (only && selected.length !== only.length) throw new Error("unknown case id in --only");
  const planned = plan(selected);
  const totalQuestions = planned.reduce((n, p) => n + p.questions, 0);

  console.log(`${selected.length} cases -> ${selected.length} JEV requests, ${totalQuestions} questions (regions of ${20} lines x ${CATS.length} categories)`);
  for (const p of planned) console.log(`  ${p.c.id.padEnd(22)} ${String(p.c.code.split("\n").length).padStart(3)} lines  ${p.regions.length} region(s)  ${p.questions} questions  [${p.c.role}]`);
  if (flag("--dry-run")) return console.log("\nDry run: nothing was sent.");

  const maxCalls = Number(opt("--max-calls") ?? 40);
  const maxCredits = opt("--max-credits") === undefined ? Infinity : Number(opt("--max-credits"));
  if (!flag("--yes")) throw new Error("This sends billable JEV requests. Re-run with --yes (and --only for a small pilot).");
  if (selected.length > maxCalls) throw new Error(`${selected.length} requests exceed --max-calls ${maxCalls}.`);

  const client = new JevClient(loadJevConfig());
  const out = opt("--out") ?? `eval/results/run-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const resume = opt("--resume");
  const results: Results = resume && existsSync(resume) ? (JSON.parse(readFileSync(resume, "utf8")) as Results) : { startedAt: new Date().toISOString(), rule: "flagged = choice != none and P(none) < 0.5", cases: [] };
  const done = new Set(results.cases.filter((r) => !r.error).map((r) => r.id));
  results.cases = results.cases.filter((r) => !r.error);
  const target = resume ?? out;

  let spent = results.cases.reduce((n, r) => n + (Number(r.billing?.creditsCharged) || 0), 0);
  let calls = 0;
  for (const p of planned) {
    if (done.has(p.c.id)) continue;
    if (spent > maxCredits) { console.log(`Stopping: ${spent} credits exceeds --max-credits ${maxCredits}.`); break; }

    // Real pipeline, with a thin wrapper that records the raw answers and the billing headers.
    const cap: { got: { answers: Record<string, RawAnswer>; model: string; billing: CaseRecord["billing"]; tokens: number | null } | null } = { got: null };
    const provider: DecisionProvider = {
      name: "jev",
      async decide(req: DecisionRequest) {
        const res = await client.decide(req);
        const answers: Record<string, RawAnswer> = {};
        for (const [qid, a] of Object.entries(res.response.answers)) if (a.type === "choice") answers[qid] = { choice: a.choice, probabilities: a.probabilities };
        cap.got = { answers, model: res.response.model, billing: res.billing, tokens: res.response.usage?.input_tokens ?? null };
        return { response: res.response };
      },
    };

    const rec: CaseRecord = { id: p.c.id, codeSha: sha(p.c.code), regions: p.regions, answers: {}, model: null, billing: null, inputTokens: null, flaggedByPipeline: 0 };
    try {
      calls++;
      const review = await runReview([sourceFromCode(p.c.path, p.c.code)], "general", provider);
      const got = cap.got;
      if (!got) throw new Error("the provider was never called");
      Object.assign(rec, { answers: got.answers, model: got.model, billing: got.billing, inputTokens: got.tokens, flaggedByPipeline: review.findings.length });
      const mine = buildObservations(p.c, p.regions, CATS, got.answers).filter((o) => o.flagged).length;
      if (mine !== review.findings.length) throw new Error(`rule mismatch for ${p.c.id}: harness flagged ${mine}, pipeline ${review.findings.length}`);
      spent += Number(got.billing?.creditsCharged) || 0;
      console.log(`ok   ${p.c.id.padEnd(22)} flagged ${review.findings.length}/${p.questions}  credits ${got.billing?.creditsCharged ?? "?"}`);
    } catch (e) {
      rec.error = e instanceof JevError ? `${e.kind}${e.status ? " " + e.status : ""}` : e instanceof Error ? e.message : "failed";
      console.log(`FAIL ${p.c.id.padEnd(22)} ${rec.error}`);
      results.cases.push(rec);
      writeFileSync(target, JSON.stringify(results, null, 1));
      if (e instanceof JevError && (e.outcomeUncertain || e.kind === "insufficient_balance" || e.kind === "auth")) { console.log("Stopping: do not continue after this kind of error."); break; }
      continue;
    }
    results.cases.push(rec);
    writeFileSync(target, JSON.stringify(results, null, 1)); // saved after every case
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log(`\n${calls} request(s) sent, ${spent} credits charged in this file. Raw results: ${target}\n`);
  score(results, target.replace(/\.json$/, ".md"));
}

main().catch((e) => {
  console.error(e instanceof JevError ? `JEV error [${e.kind}]: ${e.message}` : e instanceof Error ? e.message : "failed");
  process.exit(1);
});
