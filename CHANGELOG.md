# Daily progress log

One entry per working day, newest first. Each entry maps to that day's commit(s).

## 2026-11-30 (evening 3): Ponytail prompt change reverted
- Reverted the prompt rewrite below: it added about 450 input tokens per Claude request with no measured benefit. Prompt and its tests removed; README section 24 now records the experiment.

## 2026-11-30 (evening 2): Claude prompt upgrade from Ponytail's review method (reverted, see above)
- Looked at github.com/DietrichGebert/ponytail (MIT). Adapted its review rules (concrete case or no finding, re-check, priority order, no style taste, plain-English fields) into our Claude system prompt; nothing installed. Prompt-only, 181 tests (6 new). Quality effect not measured; no Claude or JEV call was made. README section 24.

## 2026-11-30 (night): Phase 6 hardening, first pass
- Added security headers and a nonce CSP, env check, `/api/health`, locked down `/api/jev/health`, Biome lint (ESLint blocked by TypeScript 7) with real fixes, CI workflow, Dockerfile and `DEPLOYMENT.md`. 174 tests. CI rehearsed locally from a clean checkout; the image and a real deployment are untested. Noticed `ANTHROPIC_API_KEY` is now configured here (capabilities report Claude available), which unblocks the deferred Claude and publishing tests.

## 2026-11-30 (late night, 2): publishing limited to Claude-assessed findings
- After trying the panel on a throwaway PR (#2, now closed), changed the design on the user's feedback: JEV-only findings are generic and human-edited comments defeat the purpose of an automated reviewer. Only findings Claude assessed (with evidence) can be posted, comments are generated from Claude's evidence/impact/fix and are not editable, and the panel is hidden for JEV-only reviews. Live posting test deferred until an Anthropic key exists. 161 tests.

## 2026-11-30 (late night): Phase 5 preview and publish route
- Added the publish preview/POST routes, a write-scoped client call, the claim/finish store, and the opt-in panel on the saved-review page. Posting is gated by `GITHUB_PUBLISH_ENABLED` and the App still has read-only permission, so nothing can be posted. Failed vs uncertain GitHub outcomes are handled separately (release vs lock). 17 Phase 5 tests, 157 total.
- Verified the preview against real GitHub on the saved review of closed PR #1 (read-only). Found and removed a dead import in `api/reviews/route.ts` that failed the typecheck.

## 2026-11-30 (night): Phase 5 started, safe core only
- Checked GitHub's review API docs (no idempotency key; line-outside-diff behaviour and App permission not documented, so to be verified on a test PR).
- Built `src/lib/github/publish.ts` (eligibility against the diff, safe comment text, stale-SHA check, COMMENT-only payload) with 8 tests, and the `Publication` / `PublishedFinding` tables as a database duplicate guard. Nothing can post: no write permission, no route, no UI. Design in README section 22.

## 2026-11-30 (evening): quality evaluation harness
- Built the evaluation set (35 labelled files), scorer, and cost-guarded runner (README section 21). 132 tests. Pilot of 3 requests only: each request costs 1 credit and 12 remain, so the full run (35) is parked until credits are topped up.
- GitHub push protection blocked the first push (a deliberately fake Stripe-style key in the dataset matched its scanner). Fixed by using a non-provider-format string and squashing the two unpushed commits; the bypass link was not used.

## 2026-11-30: cleanup of phase 3/4 leftovers
- Deleted the unused phase 2b modules (shared access token, in-memory limiter and dedupe) and their tests; `performReview` now takes the quota from the caller.
- Data export (`/api/account/export`, button on `/account`), optional retention purge (`REVIEW_RETENTION_DAYS`, off by default, opportunistic), `npm run check:isolation` (12 checks against the real database with two throwaway users, all passed).
- 116 tests (net +3 after removing 7 obsolete ones). Live check of the export after restarting the dev server (it had held a stale copy of the store module).
- Still open: deployment test, ESLint, Monaco from CDN, audit findings in the Prisma CLI chain, review-quality evaluation.

## 2026-11-30: phase 4 routes and pages
- Checked the GitHub App credentials against the real API (`GET /app`): read-only permissions, no webhook events.
- Linking now trusts only what GitHub lists for the user's own token (ignores the redirect's `installation_id`), personal accounts only; state cookie binds the round trip.
- New: `/api/github/connect`, `/api/github/callback`, `/api/github/review`, pages `/github` and `/github/pulls`, review button, PR reference in history. Moved the review pipeline into `src/lib/reviews/run.ts`, shared by both review routes. Partial PR coverage forces `incomplete` with no assessment.
- 12 new tests (113 total). Live checks: forged state, unlinked installation, bad input and thorough all refused without a GitHub call.
- Installed the app (all 9 repositories), linked it, listed repos and PRs against the real API.
- Opened a throwaway PR (#1) with an unsafe file and a PNG, reviewed it with JEV only: saved with PR number and commit SHAs, PNG reported as not reviewed, review marked incomplete with no assessment, identical re-request replayed without a new run. Closed the PR and deleted the branch afterwards.

## 2026-11-29 (late night): phase 4 started
- README audited and rewritten where phase 3 had made it wrong (status, env vars, architecture, API, UI, limitations, blockers); added sections 18 (phase 4 design and GitHub App setup) and 19 (project history).
- GitHub library `src/lib/github/`: config, RS256 app JWT, read-only client (pinned hosts, no redirects, installation tokens limited to pull_requests:read + metadata:read, verified installation linking), diff trimming. Migration `github_installations` (`GithubInstallation`, PR fields on `Review`).
- 17 new tests (101 total). They caught validation running after the token request and a `../x` repo name passing the check; both fixed.
- Waiting on: creating the GitHub App (README section 18). No real GitHub API call has been made.

## 2026-11-29 (night)
- Durable duplicate-submission protection in Neon (migration `durable_dedupe`: `Review.inputHash`, `ReviewLock`): stored-review replay, cross-instance one-at-a-time lock, 60 s block after an uncertain failure. `/api/reviews` now returns 409 for blocked duplicates.
- Account deletion: `/account` page with typed confirmation, cascading delete of all user data, cookie cleared.
- 9 new tests (84 total, mocked). Live checks: replay (`cached: true`, same review id), race (200 + 409, no leftover locks), cascade delete on a throwaway user. Removed my test reviews afterwards. Did not submit the delete form on the real account.

## 2026-11-29 (evening)
- Per-user quotas and shared rate limits stored in Neon (`UsageEvent`, migration `usage_events`): 10 requests/min, 3 thorough/min, daily review and Claude caps per user, plus a server-wide Claude cap. Replaced the in-memory counters in the API route; the old module stays as a fallback for scripts and tests.
- 8 new tests (75 total, mocked). Live check: 12 invalid requests gave 10 x 422 then 2 x 429.
- Gotcha: a running dev server caches the Prisma client, so restart it after `prisma generate`.
- Not verified: exhausting a real daily quota, behaviour with more than one instance.
- Upgraded Next.js 16.4.4 -> 16.4.6: one production build failed with a `SecurityFatalError` (installed version has known advisories). Typecheck, 75 tests and three consecutive builds pass on 16.4.6.
- `npm audit` still lists 5 findings, none in the app's runtime path: `prisma` CLI plus its `@prisma/config` and `effect` dependencies (high; the only suggested fix is downgrading to prisma 6.12, not done), and `monaco-editor`/`dompurify` (low). Revisit when Prisma 7 ships a patch.

## 2026-11-14
- Phase 3 scaffold: Prisma 7 schema (Auth.js tables, `Review`, `FindingState`), Neon adapter, Auth.js v5 with GitHub sign-in and database sessions.
- `/api/reviews` now requires sign-in and saves each review; added history API, `/signin`, `/history`, `/history/[id]` with delete, and saved resolve/ignore.
- Removed the shared access-token field from the UI.
- Tests: 67 passing (4 new ownership tests, mocked). Typecheck and production build pass.
- Connected Neon (needed the Mac's DNS switched to 1.1.1.1/8.8.8.8: the router's resolver refused the Neon host) and applied the `init` migration.
- Manual check with a real JEV-only review: sign-in, save, history list, reopen, resolve persists across reload, delete cascades. All worked.
- Observation: JEV flagged one line of SQL concatenation as critical for bug, security and maintainability. Only the security flag is clearly right; quality is still unmeasured.
- Added a `dev` entry (real keys) to `.claude/launch.json`.
- Not verified: second-user isolation against a real database, Anthropic modes, cancel/timeout, dark mode.

## 2026-11-13
- Initialised git repository.
- Baseline: phases 1, 2 and 2b (JEV integration, review UI, Claude analysis layer, mocked tests).
- Decided Phase 3 stack: Neon (Postgres) + Prisma, per-user auth, persistent history.
