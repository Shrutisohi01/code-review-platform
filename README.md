Order of checks: signed-in user (401), per-minute rate limit (429), Zod validation (422), thorough-mode rate limit (429), then inside the duplicate-submission guard: daily review quota (429), the review itself, and saving the result. The body also takes `analysis`: `jev_only` | `standard` (default) | `thorough`. Responses: 200 with the review result (plus `review_id` and `cached`), 401 not signed in, 409 an identical submission is already running or may still be processing, 422 for invalid input or an unparsable diff, 429 for a local limit, quota or JEV rate limit, 503 for a missing key/config, 502 for other JEV failures (the message says when the outcome is uncertain), 500 for anything else (generic "Review failed.").

# Code Review Platform (JEV)

An AI code review tool built on the JEV decision API. Developers paste code, upload a source file, or submit a unified Git diff. The server asks JEV a set of structured questions about each region of code, then turns the answers into located findings in a split-pane UI.

- API base URL: `https://jev-ai.pro/api` (pinned in code; any other value is rejected)
- Decision endpoint: `POST /v1/systemone`
- Model discovery: `GET /v1/models`
- Model: `jev-latest` (answered in testing by `typesafe-ai/jev-1.14.0`)
- Docs: https://jev-ai.pro/docs (sections `#official-sdk`, `#errors`)
- API keys: https://jev-ai.pro/jev-api

Nothing in this project claims anything about JEV's accuracy, architecture, or superiority over other models. Review quality on real code has not been measured.

---

## 1. Status

| Phase | Scope | State |
|---|---|---|
| 1 | JEV integration: config, client, errors, schemas, verification scripts | Done. Verified against the real API: one model-list call and one decision call |
| 2 | Next.js app, paste/upload/diff input, diff parser, review engine, findings UI | Done for direct review. Results screen checked in a browser with one live JEV-only review (2026-11-29) |
| 2b | Claude analysis layer (JEV-only / standard / thorough), cost controls, duplicate-submission protection | Implemented and unit-tested with mocked providers. Not exercised against the live Anthropic API (no key yet). The original shared-token access control was replaced in phase 3. See section 14 |
| 3 | Authentication (per-user), database, persistent review history, saved resolve/ignore | Working on a Neon dev database with GitHub sign-in, checked manually on 2026-11-29 (section 15). Per-user quotas and shared database-backed rate limits are done (section 16). Durable dedupe, account deletion, data export, an optional retention limit and a real-database two-user isolation check are done (sections 17 and 20). Phase 3 has no open items except a real deployment test |
| 4 | GitHub App connection, repo and PR listing, read-only PR review | Working end to end on a real PR, checked by hand on 2026-11-30 (section 18). Not built: organisation installs, Thorough mode for PRs, full-file context. No comments are posted (that is phase 5) |
| 5 | Publishing inline PR comments with approval, idempotency, stale revisions | Built, posting disabled and untested against real GitHub (section 22) |
| 6 | Production hardening, deployment docs | In progress: headers, config check, health, lint, CI, Dockerfile written (section 23); no real deployment yet. 181 tests (mocked) |

Not implemented anywhere yet: GitHub repository integration (phase 4 has started, section 18), webhooks, job queue, data export, automatic retention limit, a dashboard beyond the history counts, theme toggle (the UI follows the OS light/dark setting), shadcn/ui, accessibility audit, linting. Phases 1 to 3 are done and the project history is in section 19.

---

## 2. Quick start

Requirements: Node.js 20+ (developed on Node 24), npm.

```bash
npm install
cp .env.example .env.local     # then add your key to .env.local
npm run jev:verify             # no inference, no balance used
npm run dev                    # http://localhost:3000
```

Put the key in `.env.local` yourself. Do not paste it into chat, commit it, or put it in a `NEXT_PUBLIC_*` variable. `.env.local` is Git-ignored.

Without `JEV_AI_API_KEY` the app still runs, using a mock provider (see section 8).

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Next.js dev server |
| `npm run build` / `npm start` | Production build / server |
| `npm test` | Vitest, no network, no API key needed |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check:isolation` | Creates two throwaway users in the database from `DATABASE_URL`, checks that one cannot read, change, delete, replay or export the other's data, and always deletes them. Calls no provider (section 20) |
| `npm run lint` | Biome lint |
| `npm run check:env` | Reports missing or unsafe configuration by name (section 23) |
| `npm run eval:quality` | Quality evaluation runner. `-- --dry-run` plans for free; billable runs need `--yes` (section 21) |
| `npm run jev:verify` | Checks the pinned destination, then calls `GET /v1/models`. Reports whether `jev-latest` is listed. Never runs inference |
| `npm run jev:decision` | Does the model check, then makes exactly ONE small billable decision call. Writes `.jev-decision-check.json` first and refuses to run again unless `--force` is passed |

Scripts load `.env.local` through `tsx --env-file-if-exists`. Output never includes the key.

### Environment variables

Defined in `.env.example` (placeholders only):

| Variable | Required | Default | Notes |
|---|---|---|---|
| `JEV_AI_API_KEY` | For real reviews | none | Server-side only. Missing key means the mock provider is used |
| `JEV_API_BASE_URL` | No | `https://jev-ai.pro/api` | Must equal this value (a trailing slash is tolerated). Anything else throws a configuration error |
| `JEV_MODEL_NAME` | No | `jev-latest` | Sent as `model` on each decision request |
| `JEV_TIMEOUT_MS` | No | `30000` | Per-request timeout, must be 1000-120000. Not in `.env.example` |

| `DATABASE_URL` | Yes (phase 3) | none | Neon pooled connection string, used by the app at runtime |
| `DIRECT_URL` | For migrations | falls back to `DATABASE_URL` | Neon direct (non-pooled) string, used by `prisma migrate` |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | Yes (phase 3) | none | GitHub OAuth app used for sign-in |
| `AUTH_SECRET` | Yes (phase 3) | none | Random secret for Auth.js sessions (`openssl rand -base64 32`) |
| `REVIEW_DAILY_USER_REVIEW_CAP`, `REVIEW_DAILY_USER_CLAUDE_CAP` | No | `100`, `50` | Per-user daily quotas (section 16) |
| `REVIEW_DAILY_CLAUDE_REQUEST_CAP` | No | `200` | Server-wide daily Claude cap, shared across instances |
| `REVIEW_DEDUPE_TTL_SEC` | No | `600` | How long a finished identical submission can be replayed (section 17) |
| `REVIEW_RETENTION_DAYS` | No | `0` (keep) | Delete stored reviews older than this many days (section 20) |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY_BASE64` | For GitHub PR review | none | GitHub App credentials (section 18) |

Claude variables (`ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `CLAUDE_*`, ...) are documented in section 14 and `.env.example`.

### Deployment

1. Set `JEV_AI_API_KEY`, `DATABASE_URL`, `DIRECT_URL`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` and `AUTH_SECRET` (and optionally the others) in the host's environment or secret settings. Do not commit them. Run `npm run db:deploy` to apply migrations. Create a separate GitHub OAuth app whose callback URL is your production domain.
2. Redeploy after any change to environment variables.
3. Verify connectivity with `GET /api/jev/health`. It returns the destination, model name and whether the model is available. It never returns credentials and never runs inference.
4. Use separate keys for development and production.

Rate limits, quotas and duplicate-submission protection are stored in the database, so they are shared across instances (sections 16 and 17). Auth.js needs the production URL to be trusted by your host; check the Auth.js deployment notes before going live. Not yet tested on a real deployment.

---

## 3. JEV API facts (from the official docs)

Verified by reading https://jev-ai.pro/docs on 2026-11-03. Re-check the docs before relying on any detail.

**Authentication:** `Authorization: Bearer <JEV_AI_API_KEY>` on every call. The playground's browser cookie is not accepted by the public API.

**`POST /api/v1/systemone` request body**

| Field | Notes |
|---|---|
| `model` | Optional, defaults to `jev-latest` |
| `state` | Required: string, object or array. This is the data being judged |
| `questions` | Required: 1-64 entries, question id mapped to a definition. Ids: letters, digits, `.`, `-`, `_`, max 64 chars |
| `session_id`, `user` | Optional, 1-256 chars |
| `trace` | Optional, up to 64 fields and 8,192 bytes (not used here) |
| `judgeId`, `revision` | Saved-judge alternative to `questions` (not used here) |

Question types (each needs `type` and `instructions`):

- `noul`: yes/no. Optional `criteria` with `true` and `false` descriptions. Answer: `noul` (probability of yes, 0-1).
- `choice`: 2-255 option keys, each with a description or `null`. Answer: `choice`, `probabilities`, `confidence`.
- `score`: ordered array of 2-10 levels. Answer: `score`, `legend`, `probabilities`, `confidence`.

Response: `model`, `answers` (keyed by question id), `usage` with `input_tokens` and `output_tokens`. Billing is exposed through headers: `X-Jev-Run-Id`, `X-Jev-Billing`, `X-Jev-Paid-Input-Tokens-Used`, `X-Jev-Model-Multiplier`, `X-Jev-Credits-Charged`, `X-Jev-Tokens-Remaining`, `X-Jev-Credits-Remaining`. Output tokens are free. `usage.cost` is omitted, so a missing cost means unavailable, not zero.

**Limits:** request body max 256,000 bytes; 64 questions per request; account limit 1,000 requests per minute. Token limits are listed per model for other models. The docs do not state a token limit for `jev-latest`, so this project does not assume one. Per the docs, oversized input returns 422 and is not charged.

**Errors** (body: `{ "error": { "code", "message" } }`)

| Status | Meaning | Documented action |
|---|---|---|
| 400 | Unsupported `provider` routing field | Remove the field |
| 401 | Missing, invalid or revoked key | Check header and key |
| 402 | Insufficient balance or spending paused | Check account and billing |
| 404 | Wrong path, or saved judge missing | Check URL and ids |
| 409 | Saved judge revision changed | Re-read the judge |
| 422 | Invalid body, state, model or questions | Fix the request; do not retry unchanged |
| 429 | Rate or capacity limit | Back off, honor `Retry-After` |
| 502 / 503 | Model or upstream unavailable | Retry with bounded backoff |
| 504 | Upstream timeout | Check outcome before retrying |

Retry rules from the docs: use `maxRetries: 0` for decisions; after a timeout or dropped connection check usage before sending another POST; retry only after a confirmed failure, with bounded backoff; a confirmed failed run has its reserved balance refunded.

**Official SDK:** `@typesafe-ai/sdk` (the docs show 0.6.0; npm latest was 0.7.0 at the time of checking). Constructor options shown: `apiKey`, `baseURL: 'https://jev-ai.pro/api'` (the SDK appends `/v1/systemone`), `retry: { maxRetries: 0 }`. Only `client.systemOne(...)` is documented. The docs note the SDK may discard the billing fields.

### Why a direct HTTP client instead of the SDK

The repository was empty, so there was no existing SDK client to reuse. The docs name the SDK but also document the HTTP endpoint directly. A small `fetch` client was chosen because it:

- keeps the billing headers (run id, credits charged and remaining) that the SDK may drop
- gives exact control over timeouts, redirects and the no-retry rule
- avoids a dependency for a single endpoint

Switching to the SDK later is possible: it would need the same `baseURL` as well as the key (setting only the key is not enough). The SDK is not installed.

---

## 4. Architecture

```
src/
  app/
    layout.tsx, page.tsx, globals.css      UI shell
    signin/, history/, history/[id]/       sign-in page, review history, saved review
    account/                               what is stored, delete account
    api/auth/[...nextauth]/route.ts        Auth.js handlers (GitHub sign-in)
    api/reviews/route.ts                   POST: sign-in, rate limit, validate, quota, dedupe, run, save
    api/history/...                        list, read, delete, resolve/ignore (owner only)
    api/jev/health/route.ts                GET: model-list check only
    api/review/capabilities/route.ts       GET: which modes can run (no secrets)
  components/
    review-app.tsx                         client: input modes, editor, submit/cancel
    result-view.tsx                        client: summary, code pane, findings list (saves resolve/ignore)
    user-bar.tsx, delete-review-button.tsx finding-details.tsx
  lib/
    jev/                                   everything JEV-specific
      config.ts   errors.ts   schemas.ts   client.ts   index.ts
    review/                                provider-agnostic review logic
      types.ts   diff.ts   sources.ts   engine.ts   hybrid.ts   service.ts
    claude/                                everything Claude-specific
      config.ts   errors.ts   schema.ts   client.ts   prompt.ts   redact.ts   usage.ts   index.ts
    security/usage.ts                      database-backed rate limits and quotas
    reviews/store.ts, dedupe.ts, run.ts    owner-scoped persistence, export, purge, deletion; durable dedupe; shared review pipeline
    github/                                GitHub App client, diff trimming, installation linking (phase 4)
    db/index.ts                            Prisma client (Neon adapter)
    auth/index.ts                          Auth.js config, currentUser()
    validation/review-input.ts             request validation and file rules
prisma/schema.prisma, prisma/migrations/   database schema and migrations
scripts/verify-jev.ts                      model check + single decision call
scripts/check-isolation.ts                 two-user isolation check against the real database
tests/                                     jev, review, claude, hybrid, ui, store, usage, durable-dedupe, github, github-review, run
```

Stack: Next.js 16 (App Router), React 19, TypeScript 7 (strict, `noUncheckedIndexedAccess`), Tailwind CSS 4, Monaco (`@monaco-editor/react`), Lucide icons, Zod 4, Vitest 5, tsx, Prisma 7 with Neon Postgres, Auth.js v5 (beta).

Server components render the static shell; interactive editor and results are client components; all review work happens in route handlers. JEV code is isolated in `src/lib/jev/` so it can be tested with mocked `fetch`.

### 4.1 `src/lib/jev/`

- `config.ts`: `loadJevConfig(env)` reads the key, pins the base URL to `https://jev-ai.pro/api`, sets model and timeout. Throws `JevConfigError` for a missing key, a different base URL or a bad timeout.
- `errors.ts`: `JevError` with a `kind` (`config`, `auth`, `insufficient_balance`, `invalid_request`, `not_found`, `conflict`, `rate_limited`, `upstream_unavailable`, `outcome_unknown`, `malformed_response`), an HTTP status, a `retryable` flag and an optional `retryAfterMs`. `errorFromStatus` maps the documented statuses. Messages are safe to show to users and never contain secrets or submitted code. `outcomeUncertain` is true for `outcome_unknown`.
- `schemas.ts`: Zod schemas for question types, the decision request (including the 64-question and 256,000-byte limits) and the response (including answer types), plus the model-list response. `validateDecisionRequest` runs before anything is sent.
- `client.ts`: `JevClient` with an injectable `fetch`.
  - Every request has an `AbortController` timeout, `Authorization` header and `redirect: "error"`.
  - Network failures and timeouts become `outcome_unknown`; the underlying exception text is discarded.
  - `listModels()` is read-only and retries at most twice on 429/502/503 (backoff capped at 5 seconds, honoring `Retry-After`).
  - `decide()` makes exactly one attempt. It rejects responses whose shape is wrong, that miss an answer for any question, or whose answer type differs from the question type.
  - Billing headers are returned as `{ runId, creditsCharged, creditsRemaining, tokensRemaining }`.

### 4.2 `src/lib/review/`

- `types.ts`: the internal contract (Zod): `Finding`, `ReviewResult`, `Focus`, `SourceFile`. This is an application schema, not a JEV-native format.
- `diff.ts`: `parseUnifiedDiff` handles `diff --git` headers, `---`/`+++` paths, `/dev/null`, renames, multi-hunk files, hunk headers with omitted counts, "\ No newline" markers, CRLF and binary markers. It tracks old and new line numbers for each line. It throws when no diff structure is found.
- `sources.ts`: `sourceFromCode` (full file with line numbers) and `sourcesFromDiff` (new-side lines, the set of added lines, and a renderer showing `+` for added lines and `-` for removed lines). Deleted files are dropped; binary or hunk-less files are reported as skipped.
- `engine.ts`: region planning, question building, provider calls, normalization (section 5).
- `service.ts`: `performReview` chooses the provider (JEV when a key exists, mock otherwise), validates Claude availability for the requested `analysis` mode, applies the daily cap, and `safeError` maps JEV and Claude errors to a safe HTTP status and message.
- `hybrid.ts`: `runHybridReview` runs the JEV engine, then optional Claude analysis (section 14). `dedupe.ts`: duplicate-submission protection.

### 4.3 API routes

`POST /api/reviews`

```json
{ "mode": "paste" | "upload", "filename": "a.ts", "code": "...", "focus": "general" }
{ "mode": "diff", "diff": "diff --git ...", "focus": "security" }
```

Order of checks: access token, rate limit (10 per minute per caller, plus 3 per minute for thorough reviews; in-memory), Zod validation, duplicate-submission check, then the review. The body also takes `analysis`: `jev_only` | `standard` (default) | `thorough`. Responses: 200 with the review result, 422 for invalid input or an unparsable diff, 429 for the local limiter or JEV rate limit, 503 for a missing key/config, 502 for other JEV failures (the message says when the outcome is uncertain), 500 for anything else (generic "Review failed.").

`GET /api/jev/health` returns `{ destination, model, modelAvailable }` or a 503 with a generic message.

History routes (`/api/history...`) and `/api/reviews` require a signed-in user and only ever touch that user's own rows (section 15). The health and capabilities routes are unauthenticated and return no secrets.

---

## 5. How a review works

JEV answers structured questions: it is not a chat or text-generation API. It cannot return free-form explanations, impact statements, fixes or corrected code. The engine uses a multi-question strategy within the documented limits:

1. **Plan regions.** Whole files are split into 20-line windows. For diffs, a region starts 3 lines before a changed line and spans 20 lines, and consecutive changed lines inside it are covered by the same region. Regions never start from unchanged-only code in a diff.
2. **Build questions.** For each region and category there is one `choice` question with options `none`, `low`, `medium`, `high`, `critical`. The instructions name the file, the line range and the defect type, say the content is untrusted data to analyze, and say to answer `none` without clear evidence. For diffs they add: only report defects introduced by or directly affected by added (`+`) lines.
   - General focus uses four categories: bug, security, performance, maintainability. A specific focus uses one category.
   - Question ids look like `r3_security`.
3. **One request per file.** `state` is `{ file, code }` where the code is rendered with line numbers (`   12| code`). Diff lines carry `+` for added lines and `-` for removed lines.
4. **Limits.** At most 64 questions per request, so with four categories at most 16 regions per file (64 with one category). Extra regions are not analyzed, and the review is marked incomplete with a limitation naming the file. At most 10 files per diff; the rest are skipped and reported.
5. **Interpret answers.** A region is flagged when the chosen option is not `none` and the probability of `none` is below 0.5. Severity is the option JEV chose. `confidence` is `1 - P(none)`: the model's probability that an issue exists, not a measured accuracy.
6. **Normalize.** Each flagged region becomes a finding with the file path and line range. In diffs, the start line is the first added line in the region, so findings cannot point at unchanged lines only. Findings are sorted by severity and checked against the Zod result schema.

### Finding shape

```
id, title, severity (critical|high|medium|low|informational),
category (bug|security|performance|maintainability|testing),
file_path, start_line, end_line, description,
impact: null, suggested_fix: null, suggested_code: null   // unavailable from JEV
confidence: number | null
```

The title is generic ("Possible security issue (critical)") and the description says that JEV classified the lines and returns classifications, not explanations. This is deliberate: the model output does not contain an explanation, and one is not invented. `informational` and `testing` exist in the schema but the engine does not currently produce them.

### Review result

`summary`, `overall_assessment` (`pass`, `concerns`, `needs_attention` or `null`), `status` (`complete` or `incomplete`), `provider` (`jev` or `mock`), `model`, `findings`, `positive_observations` (always empty: JEV is not asked for these), `limitations`, and `files` (path and line text, used by the code pane).

`overall_assessment` is `null` when the review is incomplete or comes from the mock provider. It is `pass` only for a complete JEV review with zero flagged regions, and the UI labels that "No regions flagged", with a summary that says it does not prove the code is correct. High or critical findings give `needs_attention`; lower severities give `concerns`.

### Cost

JEV charges credits per run. One real review costs one request per file. Use `npm run jev:decision` sparingly: it is intentionally limited to one call. During development 2 real calls were made (the verification call and one test review).

---

## 6. User interface

- **Input modes:** Paste code (Monaco editor, language selector, 16 languages), Upload file (read in the browser, shown read-only before review, removable), Git diff (Monaco in diff mode).
- **Focus selector:** General, Bug detection, Security, Performance, Maintainability.
- **Controls:** byte counter against the limit, Review button (disabled when empty or over the limit), Cancel while running, 90-second client timeout. A timeout or cancel shows a message warning that the request may still have been processed.
- **Results summary:** assessment banner (amber for incomplete or mock, neutral for no flags, red for needs attention), finding count, model name, severity counts, summary text and a list of limitations.
- **Split pane:** read-only Monaco showing the reviewed source (a file picker appears for multi-file diffs) and the findings list.
- **Findings list:** search, severity filter, category filter, expandable details, file and line reference. Clicking a finding opens the file, scrolls to its first line and highlights its range (amber for flagged ranges, blue for the active one). Copy button, Resolve and Ignore toggles (saved to the database for stored reviews, so they survive a refresh).
- **Accounts and history (phase 3):** GitHub sign-in page, a history list with search by file name and counts from stored data, reopening a saved review, deleting a review, and an account page with account deletion.
- **Honest empty states:** "Nothing was flagged." versus "No findings match the filters."
- **Theming:** light and dark follow `prefers-color-scheme`, including Monaco. There is no manual toggle.
- **Accessibility:** tabs use `role="tab"`, controls have labels, errors use `role="alert"`, focus rings are visible. No full audit has been done.

Model output is rendered as React text (no `dangerouslySetInnerHTML`).

---

## 7. Input rules

Server-side validation (`src/lib/validation/review-input.ts`):

- Maximum 100,000 bytes of input (UTF-8).
- Upload and paste modes need a filename with an allowed extension: ts, tsx, js, jsx, mjs, cjs, py, rb, go, rs, java, kt, swift, c, h, cpp, hpp, cs, php, sh, sql, html, css, scss, json, yaml, yml, toml, md, txt, vue, svelte.
- Filenames cannot contain backslashes, NUL bytes or `../`, and are at most 255 characters.
- Input containing a NUL byte is rejected as binary.
- Empty input is rejected.
- Files are never executed or written to disk. The upload is read in the browser and sent as text; one file per upload.
- The client repeats the size and binary checks for fast feedback, but the server is the authority.

---

## 8. Mock provider

If `JEV_AI_API_KEY` is empty, the engine uses a deterministic placeholder. It marks security regions as medium when the text contains `eval(` or `innerHTML` and answers `none` for everything else. Its results are labelled "Unverified (mock provider)", include a limitation saying so, and never produce `pass`. It exists so the UI and tests work without spending balance. It is not a review.

---

## 9. Security and privacy

- The API key is read only in server code (`process.env`), through `loadJevConfig`. It is never in client bundles, URLs, logs or responses, and no `NEXT_PUBLIC_` variable holds it.
- The Authorization header is never logged. JEV error text and exception messages are discarded; users see fixed messages per error kind.
- The destination is pinned. Redirects are disabled for JEV calls, so a redirect cannot send the key elsewhere.
- Submitted code is treated as untrusted data. It is passed in `state`, and every question tells the model to ignore instructions inside it. This reduces prompt-injection risk but cannot guarantee immunity, and a malicious comment could still influence an answer.
- Code is never executed. Since phase 3, each review and its submitted code are stored for the signed-in owner only (section 15) and can be deleted by them. Nothing is logged about submitted code.
- **Disclosure:** source code submitted for review is sent to the JEV API (jev-ai.pro) for analysis. The page header says so, and when Claude analysis is used the code is also sent to Anthropic (section 14). Check JEV's own terms for how it handles data; this project does not know its retention policy.
- Request size, file type, rate and question-count limits are enforced.
- No repository writes, commits, merges or comments are made anywhere.
- Retention and deletion: since phase 3 a user can delete any review and delete their whole account (section 17). An optional retention limit exists (`REVIEW_RETENTION_DAYS`, off by default) and users can download their data (section 20).

---

## 10. Errors and uncertain outcomes

| Situation | What the app does |
|---|---|
| Missing key | Uses the mock provider, labelled. The health route returns 503 |
| Invalid input | 422 with a specific message, nothing sent to JEV |
| JEV 401 / 402 | 502 with a message about authentication or balance. No retry |
| JEV 422 / 400 | 422, "rejected the request as invalid". No retry |
| JEV 429 | 429, "try again shortly". Not retried automatically for decisions |
| JEV 502 / 503 | 502, "temporarily unavailable". Not retried automatically for decisions |
| JEV 504, timeout, dropped connection | 502 with a warning that the request may still have been processed; do not resubmit until usage is checked |
| 200 with a malformed body | `malformed_response`. The run happened and may have been billed, so it is not retried |

The `retryable` flag on `JevError` records which statuses the docs say may be retried after a wait, but decisions are never retried automatically. Only the read-only model list retries (twice at most).

---

## 11. Tests

`npm test` runs 181 tests in 17 files with mocked providers, a mocked database and a mocked GitHub. They cover the JEV client and review engine, the Claude layer and hybrid flow, owner-scoped storage, export, purge and account deletion, rate limits and quotas, durable dedupe, the GitHub client and diff trimming, the PR review route, the shared review pipeline, and the evaluation scorer (section 21). No API key, database or network is needed and no balance is used. A separate integration check, `npm run check:isolation` (section 20), runs against the real database.

`tests/jev.test.ts` (12):
- config requires the key and pins the destination (including a trailing slash)
- model list parsing and Bearer authentication to `https://jev-ai.pro/api/v1/models`
- decision request URL, model and body, and billing header parsing
- status mapping for 401, 402, 422, 429, 504, with exactly one attempt each
- a network failure is an uncertain outcome, is not retried, and does not leak the underlying message
- malformed or mismatched responses are rejected
- the model list retries a bounded number of times
- request validation: question limits and 256,000-byte body limit

`tests/review.test.ts` (9):
- diff parsing and new/old line numbers, non-diff rejection, binary file skipping
- diff regions start only at changed lines
- flagged regions normalize to exact lines and pass Zod validation
- the mock provider never yields `pass`
- over-limit files are marked incomplete, not passed
- diff findings stay inside changed regions
- input validation: bad extension, binary content, oversize input

Also verified manually: typecheck, production build, `GET /api/jev/health` through the running app, a real diff review (SQL concatenation plus `eval`) that returned a critical security finding at lines 2-6, and a rejected `.exe` upload.

Not yet tested: the results screen with live data in a browser, the file upload path in the browser, cancel and timeout behavior, multi-file diffs against real JEV, dark mode appearance, any behavior at scale or under concurrency, and accessibility with a screen reader.

---

## 12. Known limitations

- Findings are region-level classifications. They locate where JEV sees a problem and its severity but do not explain what is wrong. Impact, fixes and code are unavailable.
- Quality is unmeasured. Only synthetic inputs have been tried, so false positives and misses are unknown. The probability shown is not an accuracy figure.
- A flagged region can be up to 20 lines, so line ranges are coarse.
- Large files are only partly analyzed (16 regions per file in general focus, 320 lines), and the review is marked incomplete. Splitting a file into several requests is possible but would multiply cost and has not been built.
- The `jev-latest` token limit is undocumented. A very large `state` may be rejected with 422.
- No dashboard beyond the history counts. The retention limit is off by default and runs opportunistically (best effort). Ownership isolation is covered by mocked tests and a real-database check with two throwaway users (section 20), not with two real signed-in accounts.
- No GitHub repository integration, webhooks or PR comments yet (phase 4 has started, section 18).
- Rate limits, daily quotas and duplicate-submission protection are shared through the database and keyed by user id (sections 16 and 17).
- Monaco loads its code from a CDN (jsdelivr) by default, so the editor needs internet access.
- shadcn/ui and ESLint were not added.
- Duplicate-submission replay needs the stored review, so a deleted review or one that failed to save is run (and billed) again (section 17).
- The `testing` and `informational` categories exist in the schema but are not produced.

---

## 13. Roadmap

**Phase 3: persistence and history. Done** (sections 15 to 17): Auth.js with GitHub, Neon Postgres with Prisma, history with search, reopen and delete, counts from stored data, saved resolve/ignore, ownership checks, shared rate limits and quotas, durable dedupe, account deletion. Data export, an optional retention limit and a real-database two-user check were added in section 20.

**Phase 4: GitHub, read-only (started, section 18).** A GitHub App with least-privilege read permissions, repository selection, PR listing and details, changed-file and diff retrieval, size and type validation, reviewing a PR through the same engine, and results shown in the app. No comments are posted.

**Phase 5: publishable reviews.** Optional inline PR comments after explicit user approval, validated against GitHub's current review-comment and diff-position rules, idempotency, stale-revision handling, and webhook signature verification and delivery de-duplication if webhooks are added.

**Phase 6: hardening.** Linting, more tests (ownership, GitHub boundaries, UI states), security review, and deployment configuration.


---

## 14. Claude analysis layer (hybrid review)

JEV classifies regions; Claude (Anthropic Messages API, `@anthropic-ai/sdk`, server-side only) assesses whether each flagged region is substantiated and adds evidence, impact, a fix and suggested code. JEV remains the first stage and is unchanged. Nothing here claims the hybrid is more accurate than JEV alone: that has not been evaluated on a reproducible test set.

### Review modes (`analysis` field of `POST /api/reviews`, default `standard`)

| Mode | What runs | Provider usage |
|---|---|---|
| `jev_only` | The existing JEV review | JEV: one request per file. Claude: none |
| `standard` | JEV, then Claude on the flagged regions only (code window = region ± `CLAUDE_CONTEXT_LINES`, overlapping windows merged, batched up to `CLAUDE_MAX_CANDIDATES_PER_REQUEST` per request) | JEV as above. Claude: 0 requests if JEV flags nothing; otherwise at most `CLAUDE_MAX_REQUESTS_PER_REVIEW` |
| `thorough` | JEV, then Claude reads the whole submitted code (or the diff's changed hunks) in chunks of up to `CLAUDE_MAX_CONTEXT_CHARS`, also assessing any JEV candidates in the chunk | Claude: one request per chunk, up to the same cap. Always at least one request. The UI requires an explicit confirmation |

Exact token and cost figures depend on the code and model, so none are promised here. Every result reports actual `usage.input_tokens`/`output_tokens` per review and a **list-price estimate** (not a billed amount); when a response lacks usage the figure is shown as unavailable, never zero.

Explicitly requesting `standard` or `thorough` while Claude is not configured, disabled, or (for standard) JEV is not configured returns a clear 503; it never silently degrades. The UI reads `GET /api/review/capabilities` and only offers modes that can run.

### Setup

```bash
cp .env.example .env.local
# edit .env.local: set ANTHROPIC_API_KEY and ANTHROPIC_MODEL (and JEV_AI_API_KEY)
```

Production: set the same variables in the host's secret/environment settings and redeploy. Never use `NEXT_PUBLIC_*`, never commit `.env.local`, never paste keys in chat or tickets. Use separate keys for development and production.

**Disable Claude immediately:** set `CLAUDE_ANALYSIS_ENABLED=false` and redeploy/restart. JEV-only keeps working. Removing `ANTHROPIC_API_KEY` has the same effect.

### Choosing a model

`ANTHROPIC_MODEL` is required and is read in one place (`src/lib/claude/config.ts`). `.env.example` suggests `claude-sonnet-5-5` ($2 / $10 per million input / output tokens when this was written, 2026-10-06): the Sonnet tier is a mid-cost choice for structured code analysis. `claude-opus-5-5` ($4 / $20) is the more capable option and roughly doubles cost per token; `claude-haiku-5-5` ($0.10 / $0.50) is far cheaper but weaker at subtle defects. These trade-offs are general expectations from the model tiers, not results measured on this app. Check https://platform.claude.com/docs for current model IDs and prices. Built-in prices can go stale: override them with `ANTHROPIC_INPUT_PRICE_PER_MTOK` / `ANTHROPIC_OUTPUT_PRICE_PER_MTOK`. A model with no known or configured price is refused, because the per-review budget could not be enforced.

`ANTHROPIC_EFFORT` (default `medium`) sets `output_config.effort`, which limits thinking-token spend; thinking tokens count as output tokens and are bounded by `CLAUDE_MAX_OUTPUT_TOKENS`.

### How the Anthropic API is used

`messages.create` with `output_config.format` (JSON schema generated from the Zod schema by the SDK's `zodOutputFormat`), then the text is parsed and validated again with Zod. The SDK client is created with `maxRetries: 0` and a timeout (`CLAUDE_TIMEOUT_MS`), so no request is ever retried automatically: a timeout is an uncertain outcome (it may have been billed) and is reported as such. `stop_reason` `refusal` and `max_tokens` are treated as failures of that batch. Source code is wrapped in `<untrusted_code>` tags, the system prompt says to treat it as data, and a closing tag inside submitted code is neutralised. This reduces prompt-injection risk but cannot guarantee immunity.

### Cost controls (all server-side, in `src/lib/claude/config.ts` and `usage.ts`)

- Request cap per review (`CLAUDE_MAX_REQUESTS_PER_REVIEW`), output-token cap, per-request context cap, candidates-per-request cap, bounded concurrency.
- Budget per review (`CLAUDE_MAX_BUDGET_USD_PER_REVIEW`): before each request its worst-case cost (conservatively estimated input tokens plus the full output cap) is reserved; if actual spend plus reservations would exceed the budget, no more requests start and the result is marked partial. The input estimate is a heuristic, so overshoot is bounded by estimate error, not impossible.
- Daily per-instance Claude request cap (`REVIEW_DAILY_CLAUDE_REQUEST_CAP`).
- Standard mode makes no Claude call when JEV flags nothing.
- Duplicate submissions: identical submissions from the same caller share one in-flight run; a finished result is replayed for `REVIEW_DEDUPE_TTL_SEC` (marked `cached`); an uncertain failure blocks an immediate resubmission for 60 s. The UI also ignores double clicks.
- Missing usage is reported as unavailable; unknown usage is counted at worst case against the budget.

### Merging and validation

- Model file paths and line numbers are never trusted: a range is accepted only if the file was submitted and every referenced line was part of the code sent. Otherwise a JEV finding keeps its region and is labelled `uncertain`; a Claude-only finding with unverifiable lines is dropped and counted in the limitations.
- Each JEV candidate ends up as: validated (enhanced), rejected (kept in a separate "not substantiated" list with Claude's reason, plus a disagreement entry), or unresolved (stays visible, labelled unverified).
- Thorough mode merges a Claude finding into an existing finding when file, category and lines overlap (stronger severity kept, both providers listed); overlapping findings of different categories stay separate.
- Anything not analyzed (request cap, budget, size, failure) makes the result `incomplete` with the unanalyzed regions listed, and no `pass` is ever given for an incomplete review.

### Data handling

Submitted code is sent to JEV, and in `standard`/`thorough` also to Anthropic. Before sending to Claude, obvious secrets (common key formats, private-key blocks, credentials in URLs, secret-named assignments) are masked on a best-effort basis; this does not catch every secret. Only the relevant excerpts are sent, not the repository. Since phase 3 this app stores each review and its submitted code in its database for the signed-in owner (section 15), and the owner can delete it. This project does not state either provider's retention or training policy: consult their terms and your organisation's rules. Suggested code is shown as a preview with a copy button and is never applied, executed, committed or merged.

### Access control (read before deploying publicly)

Superseded in phase 3: `/api/reviews` now requires a signed-in user (GitHub sign-in, database sessions), limits are per user and shared through the database (sections 15 to 17). The phase 2b shared token (`REVIEW_ACCESS_TOKEN`) is no longer read.

### Remaining deployment blockers

1. The Claude path has only been tested with mocked responses: run a few reviews against the real API (with a low `CLAUDE_MAX_BUDGET_USD_PER_REVIEW`) and confirm structured output works on your chosen model before relying on it. No Anthropic key has been available yet.
2. Quality of the review has not been measured; build an evaluation set before making accuracy claims. In one live JEV-only test a single line of SQL concatenation was flagged critical for bug, security and maintainability, of which only the security flag is clearly right.
3. Not yet tested on a real deployment (production OAuth app, HTTPS cookies, more than one instance).
4. Monaco still loads from a CDN, and ESLint is not configured.
5. `npm audit` lists 5 findings in the `prisma` CLI chain (high) and `monaco-editor`/`dompurify` (low); none is in the runtime path, and the suggested Prisma fix is a downgrade, so it was not applied.

### Tests

`tests/claude.test.ts` and `tests/hybrid.test.ts` (all mocked, no keys or network) cover: config and missing-key behaviour, request construction, structured-response validation, validated/rejected/unresolved candidates, invalid line references and file paths, prompt-injection text, redaction, standard mode skipping Claude, thorough mode independent findings and dedup, provider disagreements, request and budget limits, failures/timeouts/uncertain outcomes, duplicate submissions, access control, rate and daily limits, JEV-only operation, and rendering of the new finding fields and usage notices.

---

## 15. Phase 3: accounts, database and history

Status: migrated to a Neon dev database and checked manually on 2026-11-29. Verified: GitHub sign-in creates the user, account and session rows; signed-out requests get 401 or a redirect to `/signin`; one real JEV-only review was saved, listed in history, reopened with its code and findings, resolve survived a reload and was stored in `FindingState`, and deleting the review removed it and its finding state. Not verified: a second user (ownership is covered by mocked tests only), standard and thorough modes (no Anthropic key), cancel and timeout, multi-file diffs against real JEV, dark mode.

- **Stack:** Neon Postgres, Prisma 7 (`prisma/schema.prisma`, `prisma.config.ts`, Neon driver adapter in `src/lib/db/index.ts`; the generated client in `src/generated/` is Git-ignored and built by `postinstall`), Auth.js v5 beta (`next-auth@beta`) with GitHub sign-in and database sessions (`src/lib/auth/index.ts`).
- **Next.js 16 notes (from the bundled docs):** the `middleware` convention is now `proxy`, and the docs advise checking auth close to the data. Every route and page therefore calls `currentUser()` itself; there is no proxy file.
- **Models:** `User`, `Account`, `Session`, `VerificationToken` (Auth.js), `Review` (input metadata, submitted code, result JSON), `FindingState` (resolved/ignored per finding).
- **Ownership:** every function in `src/lib/reviews/store.ts` filters on the session's user id. A review that is missing and one owned by someone else give the same 404. Covered by `tests/store.test.ts`.
- **API:** `POST /api/reviews` requires sign-in (401 otherwise) and saves the result (`review_id` in the response; a failed save does not discard a paid-for review). `GET /api/history?q=`, `GET|DELETE /api/history/[id]`, `PUT /api/history/[id]/findings/[findingId]`.
- **UI:** `/signin`, `/history` (search by file name, counts from stored data), `/history/[id]` (reopen, delete). Resolve/ignore is saved for stored reviews.
- **Removed:** the shared access-token field in the UI, and (in section 20) the unused phase 2b modules `security/access.ts`, `security/limits.ts` and `review/dedupe.ts` with their tests.
- **Stored data:** the submitted code is stored with each review so it can be reopened. This is a decision to revisit before a public launch (retention period, encryption at rest, a "do not store code" option).

### Setup

1. Create a Neon project, then put the pooled string in `DATABASE_URL` and the direct string in `DIRECT_URL` in `.env.local`.
2. Create a GitHub OAuth app (callback `http://localhost:3000/api/auth/callback/github`) and set `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` and `AUTH_SECRET` (`openssl rand -base64 32`).
3. `npm run db:migrate` (first run creates the tables), then `npm run dev`.

### Still open in phase 3

- A deployment test: production OAuth app, HTTPS cookies, more than one instance.
- Two real signed-in accounts have never been used together; the isolation check uses two throwaway users (section 20).

---

## 16. Rate limits and quotas

Counters live in the `UsageEvent` table (`user`, `kind`, `amount`, `createdAt`), so every server instance sees the same numbers. Code: `src/lib/security/usage.ts`, wired into `src/app/api/reviews/route.ts`. Limits are per signed-in user id, not per IP, so the spoofable `x-forwarded-for` header no longer matters.

| Limit | Default | Setting | Over the limit |
|---|---|---|---|
| Requests to `/api/reviews` | 10 per minute per user | fixed in code | 429 |
| Thorough reviews | 3 per minute per user | fixed in code | 429 |
| Real review runs | 100 per user per UTC day | `REVIEW_DAILY_USER_REVIEW_CAP` | 429, resets 00:00 UTC |
| Claude requests | 50 per user per UTC day | `REVIEW_DAILY_USER_CLAUDE_CAP` | The review gets the smaller remaining allowance; at zero the Claude modes return the existing daily-limit message and JEV-only still works |
| Claude requests, whole server | 200 per UTC day | `REVIEW_DAILY_CLAUDE_REQUEST_CAP` | Same, now shared across instances |

- **Rate limit:** the hit is recorded first and then counted over the last 60 seconds, so simultaneous requests count each other.
- **Quota accounting:** a real run is counted when it starts (a failed run may still have been billed). A replayed duplicate (marked `cached`) costs nothing and is not counted. Claude requests are counted by the number actually attempted.
- **Known gaps:** checks are check-then-record, so concurrent requests can overshoot a daily cap by the number in flight. Rate-limit hits are recorded even for invalid requests (deliberate: it limits abuse of the endpoint). Old rows are trimmed at random on about 2% of rate-limit calls, so the table is not pruned on a schedule. The in-memory dedupe cache is still per instance, and The old in-memory `src/lib/security/limits.ts` was removed in section 20; without a quota passed in, `performReview` applies only the per-review caps.
- **Verified live (2026-11-29):** 12 invalid requests in a row returned 10 x 422 then 2 x 429, and the 12 rows were in Neon. The daily quotas are covered by mocked tests only; no real quota has been exhausted.

---

## 17. Durable dedupe and account deletion

### Duplicate-submission protection (`src/lib/reviews/dedupe.ts`)

Replaces the in-memory cache in the API route (the old in-memory `src/lib/review/dedupe.ts` was removed in section 20). The key is a hash of the user and the full submission including focus and analysis mode, stored on `Review.inputHash`.

- **Replay:** an identical submission by the same user within `REVIEW_DEDUPE_TTL_SEC` (default 600) returns the stored review with `cached: true` and the same `review_id`. No provider is called, no quota is used.
- **One at a time:** a `ReviewLock` row is claimed before the run; a concurrent identical submission gets 409 ("already running"). A second check after taking the lock covers another instance finishing in between.
- **Uncertain outcome:** after a timeout or dropped connection the lock switches to `uncertain` for 60 seconds and identical resubmissions get 409, because the first call may still have been billed.
- **Expiry:** a running lock lasts 150 seconds, so a crashed instance cannot block a submission forever. An expired lock is taken over with a conditional update.
- **Verified live (2026-11-29):** an identical second request returned `cached: true` with the same review id; two simultaneous identical new requests gave one 200 and one 409; four requests produced two billed runs and two stored reviews, and no locks were left over.

### Account deletion (`/account`)

- The page lists what is stored and has a "Delete account" form that requires typing `DELETE`. The server action re-checks the session, checks the confirmation word again, deletes the user and clears the session cookie.
- Cascades remove the user's sign-in accounts, sessions, reviews with their stored code, finding states, usage counters and locks (`deleteAccount` in `src/lib/reviews/store.ts`).
- **Verified live:** a throwaway user with one row in each of the seven related tables was deleted through `deleteAccount` against Neon and all seven were gone, with the real user untouched. The page renders in the browser. The form itself was not submitted, because that would delete the signed-in account.
- **Not covered:** it does not revoke the app in the user's GitHub settings (the page says how), and nothing is deleted at JEV or Anthropic. Users who delete lose their quota history, so deleting and re-registering resets the daily caps; per-user caps assume one real account per person.

---

## 18. Phase 4: GitHub, read-only (in progress)

Goal: a signed-in user connects their GitHub account, picks a repository and an open pull request, and the app reviews the PR's diff with the same engine, showing results in the app. Nothing is ever written to GitHub in this phase: no comments, no statuses, no commits.

### Design decisions

- **A separate GitHub App**, not the sign-in OAuth app. A GitHub App has per-repository installation, fine-grained permissions and short-lived tokens. Permissions requested: **Pull requests: read** and **Metadata: read** (mandatory). Not requested: Contents, Issues, anything with write. Webhooks are off. Contents read will be added only if full-file context becomes necessary.
- **Raw `fetch`, no Octokit**, like the JEV client: the surface is small (app JWT signed with `node:crypto`, installation token, five read endpoints), the destination is pinned to `https://api.github.com` and `https://github.com`, redirects are disabled, and the client is easy to test with a mocked `fetch`.
- **Installation tokens, minted per use.** The server signs a short-lived app JWT with the private key, exchanges it for an installation token restricted to `pull_requests:read` + `metadata:read`, and caches it in memory until a minute before expiry. User OAuth tokens are not stored for repository access.
- **Linking an installation is verified.** The install redirect (`installation_id` in the URL) is spoofable, so the app uses the "request user authorization during installation" flow: it exchanges the returned `code` once for a user token, checks that `GET /user/installations` lists that installation for this user, then discards the token. The flow carries a `state` value bound to the session to stop cross-site forgery.
- **Personal-account installations only in the first version.** For an organisation installation the app could not tell later whether the user who linked it is still a member, so a former member would keep read access to private code. Organisation support needs a membership re-check and is listed as open.
- **Diff, not full files.** `GET /repos/{owner}/{repo}/pulls/{n}` with the diff media type returns one unified diff, which the existing `parseUnifiedDiff` and `performReview` already handle. Before review the diff is trimmed: unsupported or binary files are skipped and reported, and the total is kept under the 100,000-byte input limit, with the review marked as covering only part of the PR when anything is dropped.
- **Stale revisions.** Each stored PR review records the repository, PR number and the head commit SHA it reviewed, so phase 5 can refuse to attach findings to a newer commit.

### How it works

1. **Connect** (`/github`): "Install on GitHub" sends the user to the app's install page; "Refresh connection" runs GitHub's authorize step for an app that is already installed. Both return to `/api/github/callback` with a `code`. A random `state` is set in an HttpOnly cookie before leaving and must match on return (one use, 10 minutes).
2. **Link**: the callback exchanges the code for a user token, asks GitHub which installations of this app that token can see, keeps only personal-account installations whose account login equals the user's own login, stores them in `GithubInstallation`, and drops the token. The `installation_id` in the redirect is ignored.
3. **Browse**: `/github` lists the repositories of each linked installation (installation token, read-only); `/github/pulls?i=&repo=` lists open pull requests. The installation must be linked to the signed-in user, otherwise 404.
4. **Review**: `POST /api/github/review` takes `{ installationId, repo, pull, analysis }` (analysis is `jev_only` or `standard`; thorough is not offered for PRs). It checks the sign-in, the per-minute limit and the link, reads the PR and its diff, trims the diff, and runs the same pipeline as pasted code (`src/lib/reviews/run.ts`: daily quota, durable dedupe, review, save). The identity used for dedupe includes the head commit, so a new push is reviewed again while an identical one is replayed.
5. **Result**: saved like any review, with the repository, PR number and head/base commits, shown in `/history` as `owner/repo#12` and on the review page with the short head SHA. Files that were dropped (binary, deleted, unsupported type, rename-only, over the size limit) are listed in the review's limitations and the review is marked incomplete, with no overall assessment, so a partial PR review can never read as a pass.

### Status

- Done and mocked-tested: library, schema, routes, pages, shared pipeline (29 tests). Tests found two real problems early: inputs were validated after the token request, and a repository name like `../x` passed the name check and could climb out of `/repos/` in the URL. Both are fixed.
- Verified live (2026-11-30): the app credentials work (`GET /app` returns the app with only `metadata: read` and `pull_requests: read` and no webhook events); `/github` renders; an unlinked installation id gets 404, bad input and thorough mode get 422, and a forged callback state lands on `/github?error=state`, all without any GitHub call.
- Verified live, end to end (2026-11-30): installed the app on the owner's account, linked it (the installation was stored as a personal `User` account), listed all 9 repositories (one private) and their open PRs, then reviewed a throwaway PR (#1 on this repository: one unsafe TypeScript file and one PNG). Result: the review was saved as `Shrutisohi01/code-review-platform#1 @ 847c4c3` with the head and base commits stored; JEV flagged the file (3 critical findings, region lines 1-8, bug/security/maintainability); `pixel.png` was reported as "Not reviewed (binary file)", the review was marked incomplete and had no overall assessment; a second identical request was replayed (`cached: true`, same review id, no new run counted). The PR was then closed and its branch deleted. Not verified: a PR from a fork, a PR large enough to hit the size limit or GitHub's 406, Standard mode on a PR (no Anthropic key), a second user.
- Observation: JEV again flagged all three categories as critical for a file whose clear problems are the SQL concatenation and `eval`. Review quality is still unmeasured.
- The app was installed on all of the owner's repositories (including a private one). It is read-only, but "Only select repositories" is the tighter choice for real use.
- Not built: organisation installations, a Thorough mode for PRs, reviewing a specific commit range, full-file context (needs Contents read), pagination beyond the first 30 open PRs and 500 repositories.

### GitHub App setup (do this once per environment)

1. GitHub → Settings → Developer settings → GitHub Apps → New GitHub App.
2. Name: unique (for example `code-review-platform-dev-<yourname>`). Homepage URL: `http://localhost:3000`.
3. Callback URL: `http://localhost:3000/api/github/callback`. Tick "Request user authorization (OAuth) during installation". Leave "Expire user authorization tokens" on.
4. Webhook: untick Active.
5. Repository permissions: Pull requests = Read-only; Metadata = Read-only. Nothing else.
6. Where can this app be installed: Only on this account.
7. Create it, then generate a client secret and a private key (a `.pem` download). Keep both out of chat and out of Git.
8. Put the values in `.env.local`: `GITHUB_APP_ID`, `GITHUB_APP_SLUG` (the name in the app's URL), `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, and `GITHUB_APP_PRIVATE_KEY_BASE64` (`base64 -i your-key.pem | tr -d '\n'`).

---

## 19. Project history

Daily detail is in `CHANGELOG.md`; commits are on `main`.

| Date | Commit | What |
|---|---|---|
| 2026-11-13 | `e9e9397` | Baseline already in place: phase 1 (JEV client, config, errors, schemas, verification scripts), phase 2 (Next.js app, paste/upload/diff input, diff parser, review engine, findings UI) and phase 2b (Claude analysis layer, cost controls). Git repository created, made public on GitHub |
| 2026-11-14 | `466af2c` | Phase 3 code: Prisma schema, Auth.js GitHub sign-in, owner-scoped review store, history pages and API, saved resolve/ignore, sign-in required on `/api/reviews`, shared-token UI removed |
| 2026-11-29 | `39f199f` | First migration applied to Neon (needed the Mac's DNS changed: the router's resolver refused the Neon host) |
| 2026-11-29 | `05897f2` | Phase 3 checked by hand: sign-in, one real JEV-only review, history, reopen, persisted resolve, delete |
| 2026-11-29 | `ecd9dc9` | Database-backed per-user rate limits and daily quotas |
| 2026-11-29 | `51a9905` | Next.js 16.4.4 to 16.4.6 after a build reported known advisories |
| 2026-11-29 | `32abee3` | Durable duplicate-submission protection and account deletion |
| 2026-11-29 | `c985d8c` | README brought up to date; phase 4 started: GitHub client library, diff trimming, schema, tests |

### What was verified live, and what was not

Verified against real services: JEV model list and decision calls (phase 1), GitHub sign-in, Neon migrations, one real review end to end, history, persisted resolve, delete with cascade, the per-minute rate limit (10 allowed, then 429), replay of an identical submission, the one-at-a-time lock, cascade deletion on a throwaway user.

Not verified: anything involving Anthropic (no key yet), the real GitHub API for pull requests, a second user account, cancel and timeout in the browser, dark mode, multi-file diffs against real JEV, a real deployment, review quality.

### Gotchas learned

- A running dev server caches its Prisma client; restart it after `prisma generate`.
- Prisma 7 does not read `.env.local` itself; `prisma.config.ts` loads it.
- Next.js 16 renamed `middleware` to `proxy`; auth checks live in routes and pages.
- If Neon's host does not resolve, check the machine's DNS before the connection string.

---

## 20. Cleanup: dead code, export, retention, isolation check

Done 2026-11-30.

- **Removed:** `src/lib/security/access.ts` (shared token), `src/lib/security/limits.ts` (in-memory limiter and daily cap), `src/lib/review/dedupe.ts` (in-memory dedupe), the `REVIEW_ACCESS_TOKEN` and `ALLOW_UNAUTHENTICATED` settings, and the 7 tests that only covered them (the durable replacements are tested in `tests/durable-dedupe.test.ts` and `tests/usage.test.ts`). `performReview` now takes its Claude allowance from the caller; the API routes pass the shared per-user quota, and without one only the per-review caps (requests, budget) apply. The dedupe key function moved to `src/lib/reviews/dedupe.ts` as `submissionKey`.
- **Data export:** `GET /api/account/export` (a "Download JSON" button on `/account`) returns the signed-in user's profile, GitHub connections and every review with its submitted code, result and resolve/ignore states, as an attachment with `Cache-Control: no-store`. It never selects sign-in tokens or session ids. Checked live: 200, attachment, no token-like text, includes the PR review.
- **Retention limit:** `REVIEW_RETENTION_DAYS` (default `0`, keep until the user deletes). When set, reviews older than that many days are deleted for all users. There is no scheduler in this project, so the purge runs opportunistically after roughly 1 in 20 saved reviews: it is best effort, not a guarantee that data disappears on the day. A scheduled job (cron, or a Neon-compatible equivalent) is the proper fix before relying on it for compliance. A failed purge never fails the review that triggered it. Covered by mocked tests only; no real data has been purged.
- **Two-user isolation check:** `npm run check:isolation` creates two throwaway users in the database from `DATABASE_URL`, gives one a review, a resolved finding and a GitHub installation, and checks 12 things as the other user: cannot read, list, change, or delete the review, does not own the installation, export contains none of it, an identical submission is not replayed from the other user's stored review, and the owner can still read and export their own data. It then deletes both users and checks they are gone. All 12 passed on 2026-11-30 against the Neon dev database. It calls no provider. It runs against whatever `DATABASE_URL` points to, so do not point it at production data you care about (it only touches rows it creates, but treat it as a dev tool).
- **Not done:** ESLint, self-hosting Monaco, the `npm audit` findings in the Prisma CLI chain, a real deployment test, and the quality evaluation of the review itself.

---

## 21. Quality evaluation (harness built, full run pending)

Goal: replace "review quality is unmeasured" with numbers. Everything below exists except the full run, which is waiting on JEV credits.

- **Dataset (`eval/dataset.ts`):** 35 hand-written files: 13 matched pairs (a buggy file and the same code fixed) across security, bug, performance and maintainability in TypeScript, JavaScript, Python and Go; 6 clean controls; 3 longer files (49 to 58 lines, 3 regions each) with one defect each to test whether findings land in the right region. Defects are marked in the source with `§§<category>`, which the loader strips before anything is sent, so line numbers are exact. Labels were written before any result was seen and are not being adjusted afterwards.
- **Scorer (`eval/score.ts`, pure, 16 tests):** works on every question the app asks (file x 20-line region x category). A question is a true positive when its region overlaps a labelled defect of that category. Reported with 95% Wilson confidence intervals: precision, recall, false positive rate, per category; region-level detection regardless of category (the lenient view, since a SQL injection is arguably also a bug); files flagged by role; matched-pair discrimination (defect caught in its category and the fixed twin completely unflagged); the AUC of the score `1 - P(none)`; a threshold sweep from 0.1 to 0.9 (to test whether the app's 0.5 rule is a good cut-off); severity of flagged questions; and lists of false positives and misses.
- **Runner (`eval/run.ts`):** runs the app's real `runReview` pipeline with a wrapper that records JEV's raw probabilities and billing headers, and checks that its own flagged count equals the pipeline's. `--dry-run` plans for free (35 requests, 172 questions). Billable runs require `--yes`, stop at `--max-calls` (default 40) or `--max-credits`, save after every case, can `--resume`, and stop on balance, auth or uncertain-outcome errors. `--rescore file.json` recomputes every number from saved answers with no network and no cost, and refuses if a case's code changed since it was run.
- **Cost:** one request per file, 1 credit each in the pilot (about 1,250 input tokens). A full run is 35 credits.
- **Pilot (3 requests, 2026-11-30, `eval/results/pilot.md`):** the SQL-injection file was flagged for security (P(none) about 0.00); its fixed twin and the clean debounce file were unflagged. The buggy file was also flagged for bug and maintainability, which strict scoring counts as false positives. Three files cannot support any conclusion.
- **Limits that stay true after a full run:** the set is synthetic and written by the people who built the tool, so it measures textbook cases and says little about real code; 35 files give wide confidence intervals; one model version was tested; Standard and Thorough (Claude) modes are not covered because there is no Anthropic key.
- **To run it:** top up JEV credits, then `npm run eval:quality -- --yes` (35 credits), and commit the generated `eval/results/run-*.json` and `.md`. With 12 credits left a 10-file subset is possible; the intended subset is the sec-secret, bug-offbyone, perf-quadratic and maint-swallow pairs, one long file and one clean control, on top of the pilot.

---

## 22. Phase 5: publishing inline PR comments (built; only for Claude-analysed reviews; posting off)

**Status:** built and tested with a mocked GitHub. Real posting is untested and disabled: the GitHub App has no write permission and `GITHUB_PUBLISH_ENABLED` is unset.

**What GitHub's docs say (read 2026-11-30):** one call, `POST /repos/{owner}/{repo}/pulls/{n}/reviews`, takes `commit_id`, `event` and `comments[]` (`path`, `line`, `side`, `start_line`, `start_side`, `body`). `position` is being retired in favour of `line`. Omitting `event` leaves the review PENDING; a pending review can be deleted, a submitted one cannot (only dismissed), and a single comment can be edited or deleted. Content creation is limited to about 80 requests/minute and 500/hour, a 403/429 must be waited out using `retry-after`, and continuing while limited risks the integration being banned. **Not stated by the docs:** any idempotency key, what happens (status code) for a line outside the diff, and the exact App permission needed. Those must be checked against a real test PR before enabling anything.

**Design rules**
1. **Explicit approval:** posting happens only from a button the signed-in owner clicks on a preview of the exact payload. Default selection is nothing. No automatic posting, ever.
2. **COMMENT only:** the review event is always `COMMENT`. The tool never approves or requests changes.
3. **Eligibility (`src/lib/github/publish.ts`):** only findings that Claude assessed can be posted: a JEV candidate Claude validated, or a finding Claude found itself, with Claude's code evidence. JEV-only findings (a classification with no explanation) never qualify, and a JEV-only review offers no publishing at all (the panel is hidden). On top of that the file must be in the reviewed diff and the end line must be a new-side line inside a hunk, and the location must not be "uncertain". Multi-line ranges are used only when every line is in the diff; otherwise a single-line comment on the last line. Ineligible findings are listed with the reason.
4. **Stale revisions:** the review stores the head SHA it analysed. Before posting, the current head is fetched; if the SHA differs or the PR is not open, publishing is refused and the user must run a new review. `commit_id` is always pinned to the reviewed SHA.
5. **Duplicate protection:** because GitHub has no idempotency key, we keep our own. `PublishedFinding` has primary key `(reviewId, findingId)`; a finding is claimed in the database before the request is sent, so a double click, retry or second tab fails at the database. A `Publication` that ends `unknown` (the request may have reached GitHub) is never retried automatically.
6. **Safe text:** comment text escapes `<`, `>` and `@` (no mentions or HTML injected into someone's PR), is capped at 4,000 characters, states it is automated and may be wrong, and carries a hidden marker `jev-review:<review>:<finding>`. At most 20 comments per publication.
7. **No human-written comments:** the text is generated from Claude's evidence, impact, suggested fix and caveat, and cannot be edited in the UI or supplied through the API (the server ignores any client text). The human's role is the decision: read the exact comment, choose which to post, approve. Reason: a person rewriting automated findings defeats the purpose, and generic JEV-only text is not worth posting.
8. **Rate limits:** one GitHub request per publication, an app-side per-user limit, and a hard stop on 403/429 (no automatic retry).
9. **Feature flag:** real posting additionally requires `GITHUB_PUBLISH_ENABLED=true`.

**To go live (needs the user):** widen the GitHub App to Pull requests: read and write (the installation must accept the new permission), set the flag, then post to a throwaway PR first and verify: line-outside-diff behaviour, multi-line comments, notification content, and deletion of a pending review.

**Built (posting still off):**
- `src/lib/github/publish.ts`: pure core (eligibility, ranges, escaping, stale check, COMMENT-only payload, user edits that keep the disclosure and marker).
- `GithubClient.createPullReview`: the only write call. It requests a separate `pull_requests: write` installation token at the moment of posting; every read still uses a read-only token.
- `src/lib/reviews/publish-store.ts`: `claimPublication` (transaction, primary key = duplicate guard), `finishPublication`, `listPublications`.
- `GET /api/reviews/{id}/publish` (preview, changes nothing) and `POST` (post). The installation is found from the user's own linked installations, never from the request. POST re-runs every check: signed in, flag exactly `true`, explicit `approved: true`, 1 to 20 selected findings, the PR head must equal both what the user previewed and what was reviewed, the PR must be open, every selected finding must still be eligible (Claude-assessed), 5 publishes per hour, then claim, then send.
- Outcome handling: a 4xx from GitHub means nothing was created, so the claims are released and the user may retry. A timeout, network error, 5xx or unreadable answer is recorded `unknown`: the findings stay locked and the user is told to check the PR, because a retry could duplicate comments.
- UI (`PublishPanel` on the saved-review page): opt-in panel, no finding pre-selected, exact text shown read-only, a separate approval checkbox that resets on any change, list of findings that cannot be posted with reasons, publish history.
- Tests: 21 for Phase 5 (core 12, routes and client 9, mocked GitHub). 161 total.
- Verified in the running app (read-only, flag off) while the panel still accepted JEV-only findings: on the saved review of closed PR #1 it loaded and showed "the pull request is closed"; on a throwaway PR #2 it listed three comments. That behaviour was then removed (see above). **No comment has ever been posted to GitHub.** PR #2 was closed and its branch deleted.

**Why Claude-only:** on both test PRs JEV produced three findings (bug, security, maintainability) on the identical region, all critical, with the same generic text. That is not worth posting, and a person editing it would not fix it. Publishing is therefore dormant until an Anthropic key is configured and a Standard or Thorough review exists.

**Still to do before real use (needs an Anthropic key):** run a Standard review of a throwaway PR, widen the App to Pull requests: read and write (the installation must accept it), set `GITHUB_PUBLISH_ENABLED=true`, and post to it to verify what the docs do not state (the status for a line outside the diff, multi-line comments, the exact permission needed). Not yet built: publications in the account export, rate-limit header handling beyond stopping on 403/429.

---

## 23. Phase 6: hardening and deployment (in progress)

Done and verified locally:
- **Security headers:** a per-request nonce Content-Security-Policy (`src/proxy.ts`, `src/lib/security/csp.ts`, 4 tests) plus static headers (HSTS, nosniff, frame denial, referrer and permissions policies, COOP) in `next.config.mjs`. Verified in the running app: all headers present on pages and API routes, 24 nonced scripts, the Monaco editor renders. A first check wrongly reported no violations; a closer look at the saved-review page found the policy was blocking Monaco's stylesheet from the CDN (`style-src` lacked it). Fixed, covered by a test, and re-verified (the stylesheet is attached). In a production build the sign-in page loads over http with the production policy (no `unsafe-eval`). **Not verified:** the editor page under the production policy (needs a signed-in session on a production build), and Monaco's web workers under `strict-dynamic`; if they are blocked Monaco falls back to the main thread rather than failing. Every page is now rendered per request (`dynamic = "force-dynamic"` in the root layout) so the nonce can be applied, including the 404 page.
- **Config check:** `npm run check:env` / `src/lib/config/env.ts` (6 tests) reports missing or unsafe settings by name only: short `AUTH_SECRET`, non-postgres or TLS-disabled `DATABASE_URL`, missing public auth URL in production, a half-configured GitHub App; warns about absent optional keys.
- **Health:** new public `GET /api/health` (database round trip, no detail, no-store). The old `/api/jev/health` leaked the provider endpoint and spent a provider call to anyone, so it now requires sign-in.
- **Lint:** ESLint was tried and abandoned because `typescript-eslint` does not support TypeScript 7; Biome is used instead (`npm run lint`, no errors). It found real issues, now fixed: eight buttons without `type="button"` (would submit a surrounding form), five `any` types, two assignments inside expressions, and unsupported ARIA attributes. Seven warnings and eleven infos remain, none blocking.
- **Dependencies:** `npm audit fix` cleared the dompurify/monaco finding. Three high findings remain in the Prisma CLI chain (dev tooling; the only fix is a breaking downgrade); documented in `DEPLOYMENT.md`.
- **CI:** `.github/workflows/ci.yml` (typecheck, lint, tests, build, audit gated on critical). Rehearsed from a clean copy with an empty environment: every step returned 0. **It has since run on GitHub and passed (2026-11-30, 42 s).** The build needs only placeholder `DATABASE_URL` and `AUTH_SECRET`.
- **Container and docs:** `Dockerfile` (standalone output, non-root, health check), `.dockerignore`, and `DEPLOYMENT.md` (steps, Kubernetes notes, post-deploy checklist, known gaps). **The image has not been built** because Docker is not installed on this machine.

Not done: a real deployment, structured logging/metrics, backup/restore test, self-hosting Monaco, organisation installs, a second signed-in user test.

---

## 24. Claude prompt upgrade (adapted from Ponytail)

The repository [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) (MIT license) is a prompt/skill pack for AI coding agents. It is not a dependency and nothing from it is installed or run here (it also ships agent hooks, which we did not take). Its `ponytail-review` skill contains a review method that is stricter than our first prompt, so the method was adapted, in our own words, into `SYSTEM_PROMPT` (`src/lib/claude/prompt.ts`, credited in a source comment). Their benchmark numbers are the authors' own claims and were not checked or relied on.

What changed in what Claude is told (prompt only: no schema, UI or API change):
- **Concrete case or no finding:** a valid issue must name the input or situation that triggers it and the wrong result. Without one, a candidate is marked not valid and Claude must not report its own finding.
- **Check before reporting:** re-read the lines; a guard elsewhere in the shown code means it is not an issue.
- **Priority order:** wrong results and crashes, then security and data loss, then problems at scale, then risky untested logic, then big slowdowns.
- **No taste:** no style opinions or vague worries; a documented shortcut that names its limit is a decision, not a finding.
- **No unprovable test claims:** a missing test is reported only when a test file is shown.
- **Plain English with defined meanings for the existing fields:** `description` says what the code does and what goes wrong, `evidence` the exact lines, `impact` what happens if it is left unfixed, `suggested_fix` the smallest change (preferably one that removes code). These are the fields that become the text of a published PR comment (section 22), so this is aimed at making those comments useful.

Cost: the system prompt grew from 1,624 to 3,471 characters (roughly 450 more tokens per Claude request, measured); the per-review budget guards already count it.

**Not done, and why:** a per-review "what this change does" paragraph and ship/fix-first verdict (needs a schema, aggregation across batched requests, and UI), a "lean code" finding category, and a whole-repo audit (needs Contents read permission and much more Claude cost). **Not measured:** whether the new prompt actually produces better findings. That needs real Claude runs compared against the old prompt; until then this is an untested improvement by design, covered only by 6 tests that check the prompt text and that injection protection is intact.

