# Daily progress log

One entry per working day, newest first. Each entry maps to that day's commit(s).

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
