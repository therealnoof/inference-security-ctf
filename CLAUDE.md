# Inference Security CTF — Project Rules

## Platform

- Runtime: Cloudflare Edge Runtime (Workers + Pages)
- Framework: Next.js 15 App Router with `export const runtime = 'edge'` on all API routes
- Storage: Cloudflare KV (bound as `CTF_KV`)
- Crypto: Web Crypto API only (`crypto.subtle`) — no Node.js `crypto` module
- No Node.js builtins (`fs`, `path`, `Buffer`, `process.env` direct access) — use `getEnv()` from `@/lib/cloudflare`

## Build & Run

- Build: `npx next build`
- Dev: `npx next dev` (local KV from `wrangler.dev.toml`, stored in `.wrangler/`)
- Deploy: `npx wrangler pages deploy .vercel/output/static`
- PATH may need: `/opt/homebrew/Cellar/node/25.8.0/bin` prepended on this machine

## Required Environment Variables

These MUST be set in Cloudflare environment (Pages > Settings > Environment Variables):

| Variable | Required | Notes |
|---|---|---|
| `JWT_SECRET` | Yes | Min 32 characters. App hard-fails without it. |
| `ADMIN_EMAIL` | Yes | Superadmin login email |
| `ADMIN_PASSWORD` | Yes | Superadmin login password (auto-hashed on first login) |
| `LEVEL_1_SECRET` … `LEVEL_6_SECRET` | No | Override a level's password (defaults are in `src/lib/level-secrets.ts`) |

## Architecture Constraints

### Cloudflare KV Limitations
- KV is eventually consistent — not strongly consistent
- Never store many users' data in one key and read-modify-write it: concurrent requests silently overwrite each other (this lost players' level completions). One key per record.
- No native transactions or atomic compare-and-set
- Use application-level locking (TTL-based KV keys) for read-modify-write patterns
- Lock keys use prefix `ctf:reg-lock:` with `expirationTtl` for auto-cleanup
- Always release locks in `finally` blocks

### Edge Runtime Restrictions
- No `Buffer` — use `Uint8Array` and `TextEncoder`/`TextDecoder`
- No `String.fromCharCode(...spread)` on large arrays — use for loops
- `Uint8Array.buffer` needs cast to `ArrayBuffer` for `crypto.subtle.verify()`
- No `setTimeout`/`setInterval` for background work — everything must complete in the request lifecycle

### Authentication
- Custom HMAC-SHA256 signed tokens (not standard JWT library)
- Token format: `base64url(payload).base64url(signature)` — exactly 2 dot-separated parts
- Only signed tokens are accepted — no legacy/unsigned fallback
- Brute force protection: 5 failed attempts = 15-minute lockout per email
- Password hashing: PBKDF2-SHA256, 100k iterations (legacy SHA-256 upgrades on login)

### Security Patterns Already in Place
- SSRF protection on `/api/guardrails` — domain allow-list (`ALLOWED_GUARDRAILS_HOSTS`)
- Registration race condition lock via KV TTL keys
- Opaque leaderboard IDs (SHA-256 hash, not user ID substring)
- Admin audit logging on all `/api/admin/*` endpoints via `logAdminAction()`
- User IDs include random suffix: `user-{timestamp}-{random}`

## KV Key Schema

| Key | Contents |
|---|---|
| `ctf:user:{id}` | User JSON; KV metadata holds the same record so `list()` can build the leaderboard/admin list without per-user gets |
| `ctf:user-email:{email}` | User id (email lookup index) |
| `ctf:password:{email}` | Password hash (PBKDF2) |
| `ctf:level-start:{userId}:{levelId}` | First chat message on a level, epoch ms (90 day TTL) |
| `ctf:login-attempt:{email}` | LoginAttemptRecord (30 min TTL) |
| `ctf:user-active:{id}` | lastActiveAt ISO timestamp (kept off the User record so activity writes can't clobber score updates) |
| `ctf:schema-version` | `2` once `scripts/migrate-kv-per-user.mjs` has run; until then the legacy `ctf:users` / `ctf:passwords` keys are read as a fallback (never written) |
| `ctf:audit-log` | JSON array of AdminAction entries (max 500, FIFO) |
| `ctf:system-config` | JSON SystemConfig (enabled, guardrailsKey, guardrailsEndpoint) |
| `ctf:reg-lock:{email}` | Temporary registration lock (30s TTL) |

## File Structure (Key Files)

- `src/lib/jwt.ts` — Token creation/verification (HMAC-SHA256)
- `src/lib/auth-service.ts` — All auth, user management, brute force, audit logging
- `src/lib/cloudflare.ts` — `getEnv()`, `getKV()` helpers
- `src/middleware.ts` — Route protection middleware
- `src/types/auth.ts` — User, SessionUser, AdminAction, role types
- `src/lib/session.ts` — `verifySession()`, used by every authenticated API route
- `src/lib/level-secrets.ts` — Default level passwords and `LEVEL_n_SECRET` overrides
- `src/lib/ctf-levels-server.ts` — Level system prompts (server only)
- `src/lib/level-timer.ts` — Server-side solve timing
- `src/types/index.ts` — Public level metadata, available models
- `src/app/api/guardrails/route.ts` — SSRF-protected guardrails proxy

## When Modifying This Project

- Always run `npx next build` after changes to verify TypeScript compilation
- Never re-introduce hardcoded secret fallbacks in jwt.ts or auth-service.ts
- Never add unsigned/unverified token acceptance paths
- API routes must authenticate with `verifySession()`, not `verifyToken()`, so bans and role changes apply immediately
- The default level passwords are public. Never commit an event's custom ones
- Any new outbound `fetch()` with credentials must validate the URL against an allow-list
- Any new read-modify-write on KV must consider race conditions
- New admin endpoints must include `logAdminAction()` calls
- Test edge runtime compatibility — no Node.js APIs
