# Deployment guide

Status: **written, not yet exercised on a real host.** The CI steps (install, typecheck, lint, tests, build, audit) were rehearsed from a clean checkout with an empty environment. The Dockerfile has **not been built** (Docker was not available when it was written). Nothing here has run behind a real domain, load balancer or TLS terminator. Treat the first deployment as the test of this document and fix it where it is wrong.

## What you need

| Piece | Notes |
|---|---|
| Node 24 | Or the Docker image (Node 24 Alpine). |
| Neon Postgres | `DATABASE_URL` = pooled URL used by the app; `DIRECT_URL` = direct (non-pooled) URL used only for migrations. TLS required (`sslmode=require`). |
| GitHub OAuth app (sign-in) | Callback URL `https://<your-domain>/api/auth/callback/github`. Separate from the local-development app. |
| GitHub App (PR review) | Callback URL `https://<your-domain>/api/github/callback`, tick "Request user authorization (OAuth) during installation". Permissions: Pull requests read, Metadata read. Webhooks off. (Read and write only when publishing comments is enabled, which needs an Anthropic key.) |
| JEV API key | `JEV_AI_API_KEY`. Without it the app runs on a mock engine. |
| Anthropic key (optional) | Enables Standard/Thorough analysis. Comment publishing also needs it. |

Variables are listed in `.env.example` and the README (section 5 and section 16). Production-only requirements: `AUTH_SECRET` of at least 32 random characters (`openssl rand -base64 32`), and `AUTH_URL=https://<your-domain>` (or `AUTH_TRUST_HOST=true`) when running behind a proxy.

Check the configuration before starting (prints names only, never values; exits 1 when something required is missing):

```bash
npm run check:env
```

## Steps

1. Create the Neon database; copy the pooled and direct URLs.
2. Create the production GitHub OAuth app and GitHub App with the callback URLs above.
3. Put every variable in the host's secret store. Never commit them; `.env*` is git-ignored.
4. Apply migrations from a deploy job or your machine, **not** at container start:
   ```bash
   DIRECT_URL=... npm run db:deploy
   ```
5. Start the app, either:
   - Node: `npm ci && npm run build && npm start`, or
   - Docker: `docker build -t code-review . && docker run -p 3000:3000 --env-file prod.env code-review` (untested; see above).
6. Check `GET /api/health`: `{"status":"ok"}` means the process is up and the database answers; 503 means the database is unreachable. It returns no configuration or error detail, so it is safe for a load balancer.
7. Sign in, connect GitHub (`/github`), and review a throwaway PR end to end before real use.

## Kubernetes notes (for later)

- Readiness and liveness probes: `GET /api/health` on port 3000.
- The app keeps state in Postgres only (sessions, rate limits, quotas, dedupe locks), so replicas need no sticky sessions. The GitHub installation-token cache is per process, which only costs an occasional extra token request.
- Inject variables from a `Secret`. Run `db:deploy` as a Job before rolling out a new image.
- The container runs as a non-root user and needs no writable filesystem.

## Security configuration already in place

- Per-request nonce Content-Security-Policy (`src/proxy.ts`, `src/lib/security/csp.ts`): scripts only by nonce, no `unsafe-eval` in production, no framing, no plugins, restricted form targets. Static headers in `next.config.mjs`: HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`. Every page is rendered per request so the nonce can be applied.
- The editor loads Monaco from `cdn.jsdelivr.net` (allowed in the CSP). Self-hosting it would remove that third-party dependency.
- The unauthenticated `/api/jev/health` was changed to require sign-in; `/api/health` is the public one.
- Secrets are never logged or returned; error messages from GitHub and providers are replaced with fixed text.

## After the first deployment, verify

- [ ] Sign-in round trip on the real domain (OAuth callback, secure cookies).
- [ ] The Monaco editor loads and highlights under the production CSP (its web workers load from a blob; check the browser console for CSP errors).
- [ ] `/api/health` returns ok, and 503 when the database URL is wrong.
- [ ] Response headers on `/` match the list above (browser dev tools, Network).
- [ ] A second real user cannot see the first user's reviews (`npm run check:isolation` covers this with fixtures).
- [ ] Rate limits and daily quotas behave as configured.

## Known gaps

- High-severity `npm audit` findings in the Prisma CLI's dependency chain (`prisma` > `@prisma/config` > `effect`, a ReDoS). It is dev/deploy tooling, not part of the running server, and the only offered fix is a major downgrade of Prisma. CI therefore gates on critical only. Revisit when Prisma publishes a fixed release.
- No application-level logging, metrics or alerting; use the platform's logs. No backups are configured here: use Neon's point-in-time restore and test a restore.
- Organisation installs of the GitHub App, and fork PRs, are not supported.
