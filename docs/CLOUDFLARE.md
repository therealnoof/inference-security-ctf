# Cloudflare Pages Deployment Guide

Deploy the Star Gate CTF to Cloudflare Pages with KV storage. This guide covers both first-time setup and spinning up additional instances on subdomains (e.g. `defcon.stargatectf.com`).

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Prerequisites](#prerequisites)
3. [Step 1 — Create a KV Namespace](#step-1--create-a-kv-namespace)
4. [Step 2 — Create the Pages Project](#step-2--create-the-pages-project)
5. [Step 3 — Set Environment Variables](#step-3--set-environment-variables)
6. [Step 4 — Bind KV to the Project](#step-4--bind-kv-to-the-project)
7. [Step 5 — Deploy](#step-5--deploy)
8. [Step 6 — Custom Domain / Subdomain](#step-6--custom-domain--subdomain)
9. [Step 7 — Create the Admin Account](#step-7--create-the-admin-account)
10. [Step 8 — Configure LLM & Guardrails (Admin Panel)](#step-8--configure-llm--guardrails-admin-panel)
11. [Deploying a Second Instance](#deploying-a-second-instance)
12. [New Workers Builds UI — Interim Setup (2026+)](#new-workers-builds-ui--interim-setup-2026)
13. [KV Storage Structure](#kv-storage-structure)
14. [Useful Wrangler Commands](#useful-wrangler-commands)
15. [Troubleshooting](#troubleshooting)

---

## Architecture Overview

```
User Browser ──► Cloudflare Edge (Pages + Workers) ──► KV Store
                         │
                         ├──► Anthropic API (Claude)
                         ├──► Google Gemini API
                         ├──► xAI API (Grok)
                         └──► CalypsoAI / F5 Guardrails API
```

- **Cloudflare Pages** hosts the Next.js app on the Edge Runtime via `@cloudflare/next-on-pages`.
- **Cloudflare KV** stores all user accounts, passwords, game progress, and system configuration (LLM keys, guardrails keys, etc.).
- **No database or server required** — everything runs serverless at the edge.

---

## Prerequisites

| Requirement | Notes |
|---|---|
| **Node.js 18+** | `node --version` |
| **Wrangler CLI** | `npm install -g wrangler` then `wrangler --version` |
| **Cloudflare account** | Free plan works. [dash.cloudflare.com](https://dash.cloudflare.com) |
| **Git repo access** | The project source code |

---

## Step 1 — Create a KV Namespace

Each deployment needs its own KV namespace (this keeps user data isolated between instances).

**Option A — Dashboard:**
1. In the left sidebar, go to **Storage & Databases → Workers KV**
2. Click **Create Instance** (top right), then **Create a KV namespace**
3. Name it (e.g. `CTF_KV_DEFCON` or `CTF_KV_PROD`)
4. Copy the **Namespace ID** — you'll need it later

> **Note:** KV namespaces are standalone resources — you don't need to create a Worker first. You create the namespace here, then bind it to your Pages project in Step 4.

**Option B — CLI:**
```bash
wrangler kv namespace create "CTF_KV_DEFCON"
# Output: { id: "abc123..." }
```

> **Important:** If you are running multiple instances (e.g. production + defcon), create a **separate** KV namespace for each. This gives each instance its own users, scores, and admin config.

---

## Step 2 — Create the Pages Project

**Option A — Git Integration (Recommended):**
1. Go to **Workers & Pages**, click the **+ Add** icon (top right), and select **Pages**
2. Click **Connect to Git**
3. Choose your GitHub/GitLab repository and branch (`master`)
4. Configure build settings:

| Setting | Value |
|---|---|
| Framework preset | None |
| Build command | `npx @cloudflare/next-on-pages` |
| Build output directory | `.vercel/output/static` |

5. Click **Save and Deploy** (the first deploy will fail until you add KV bindings — that's OK)

**Option B — Direct Upload via CLI:**
```bash
# Clone and install
git clone <your-repo-url> && cd inference-security-ctf
npm install

# Build for Cloudflare
npx @cloudflare/next-on-pages

# Create project and deploy
wrangler pages project create star-gate-ctf-defcon
wrangler pages deploy .vercel/output/static --project-name=star-gate-ctf-defcon
```

---

## Step 3 — Set Environment Variables

In the Cloudflare Dashboard:
1. Go to **Workers & Pages → your project → Settings → Environment variables**
2. Add the following for **Production** (and optionally Preview):

| Variable | Value | Required? |
|---|---|---|
| `JWT_SECRET` | A random 32+ character string (generate with `openssl rand -base64 32`) | **Yes** |
| `ADMIN_EMAIL` | Email for the default admin account (e.g. `admin@stargatectf.com`) | **Yes** |
| `ADMIN_PASSWORD` | Password for the default admin account | **Yes** |

> **Note:** `ADMIN_EMAIL` and `ADMIN_PASSWORD` are only used on the **first login** with that email, which creates the `superadmin` account. After that, the password is hashed and stored in KV. Changing these env vars later will **not** update the existing account — use the in-app password change feature instead.
| `NEXT_PUBLIC_AUTH_PROVIDER` | `basic` (for email/password auth) | No (defaults to `basic`) |
| `LEVEL_1_SECRET` … `LEVEL_6_SECRET` | Your own level passwords | No, but recommended for events (the defaults are public) |
| `NODE_VERSION` | `20` | Recommended |

> **Note:** LLM API keys (Anthropic, Gemini, xAI) and F5 Guardrails keys are **not** set as environment variables. They are configured through the Admin Panel UI and stored in KV. This makes it easy to rotate keys without redeploying.

### Auth0 (Optional — for Google/GitHub OAuth)

> **Note:** You will need to create a free Auth0 developer account if you want to use the Auth0/SSO feature. Creating an account is out of scope for this guide but you can find information at [https://auth0.com/signup](https://auth0.com/signup).

If you want OAuth login in addition to email/password:

| Variable | Value |
|---|---|
| `AUTH0_CLIENT_ID` | From your Auth0 application settings |
| `AUTH0_CLIENT_SECRET` | From your Auth0 application settings |
| `AUTH0_ISSUER` | `https://your-tenant.auth0.com` (**must** include `https://`) |
| `NEXTAUTH_URL` | `https://defcon.stargatectf.com` (your instance's domain) |
| `NEXT_PUBLIC_AUTH_PROVIDER` | `auth0` |

> **Important:** If an env var doesn't seem to take effect after saving and redeploying, try **deleting** the variable and re-creating it. Cloudflare can sometimes cache old values.

**Auth0 Application Settings** — In your Auth0 dashboard, configure these for each instance URL:

| Setting | Value |
|---|---|
| **Application Type** | Regular Web Application |
| **Allowed Callback URLs** | `https://your-domain.com/api/auth/callback/auth0` |
| **Allowed Logout URLs** | `https://your-domain.com` |
| **Allowed Web Origins** | `https://your-domain.com` |
| **Grant Types** (Advanced Settings) | Authorization Code must be enabled |

If using multiple instances with the same Auth0 application, add all URLs as comma-separated values (e.g. `https://stargatectf.com/api/auth/callback/auth0, https://defcon.stargatectf.com/api/auth/callback/auth0`).

---

## Step 4 — Bind KV to the Project

This is the most critical step. The app looks for a KV binding named `CTF_KV`.

> **Important:** KV bindings are managed per-project in the Cloudflare dashboard (not in `wrangler.toml`). This allows multiple Pages projects to use the same repo while each pointing to its own KV namespace. **Every Pages project must have this binding configured manually.**

1. Go to **Workers & Pages → your project → Settings → Bindings**
2. Under **KV namespace bindings**, click **Add binding**
3. Set:
   - **Variable name:** `CTF_KV`
   - **KV namespace:** Select the namespace you created in Step 1
4. Click **Save**

> The binding name **must** be exactly `CTF_KV` — the app code references this name.

Also add the **Compatibility flags**:
1. Go to **Settings → Compatibility flags**
2. Add: `nodejs_compat_v2`
3. Set compatibility date to `2024-09-23` or later

---

## Step 5 — Deploy

**If using Git integration:**
- Push to your connected branch — Cloudflare auto-deploys on each commit
- Or go to **Deployments** and click **Retry deployment** to redeploy manually

**If using CLI:**
```bash
npx @cloudflare/next-on-pages
wrangler pages deploy .vercel/output/static --project-name=star-gate-ctf-defcon
```

Verify the deployment:
1. Visit your `*.pages.dev` URL (shown in the dashboard)
2. You should see the Star Gate CTF login page with the HAL 9000 eye

---

## Step 6 — Custom Domain / Subdomain

To use a subdomain like `defcon.stargatectf.com`:

### If your domain is already on Cloudflare DNS:

1. Go to **Workers & Pages → your project → Custom domains**
2. Click **Set up a custom domain**
3. Enter: `defcon.stargatectf.com`
4. Cloudflare will automatically create the DNS record
5. SSL certificate is provisioned automatically (takes a few minutes)

### If your domain is on an external registrar:

1. Add the domain to Cloudflare (transfer DNS or use CNAME setup)
2. Add a CNAME record:
   ```
   defcon  CNAME  your-project.pages.dev
   ```
3. Then set up the custom domain in the Pages dashboard as above

---

## Step 7 — Create the Admin Account

On first visit to the site:

1. Open `https://defcon.stargatectf.com/login` in your browser (**don't** register this account)
2. Log in with the `ADMIN_EMAIL` and `ADMIN_PASSWORD` you set in Step 3
3. The first login creates the account with the `superadmin` role
4. You should see the **Admin** button in the top menu bar

> `ADMIN_EMAIL` is reserved and can't be registered. Every registered account gets the default `player` role.

---

## Step 8 — Configure LLM & Guardrails (Admin Panel)

1. Click **Admin** in the top menu bar
2. In the **Provider Settings** section:
   - Select your LLM provider (Anthropic, Google Gemini, or xAI)
   - Enter the API key
   - Choose the model
   - Click **Test Connection** to verify
   - Click **Save Configuration**
3. (Optional) In the **Guardrails** section:
   - Enter your F5/CalypsoAI API key
   - Set the endpoint (default: `https://www.us1.calypsoai.app/backend/v1/scans`)
   - Click **Test Connection** to verify
   - Click **Save Configuration**
4. Toggle **Enable System Keys** to activate

Once enabled, all players will use the admin-configured LLM — they don't need their own API keys.

---

## Deploying a Second Instance

To run a separate instance (e.g. for DEF CON vs. a backup):

1. **Create a new KV namespace** (Step 1) — this gives the instance its own isolated data
2. **Create a new Pages project** (Step 2) — pointed at the same Git repo/branch
3. **Set environment variables** (Step 3) — use a **different** `JWT_SECRET` for security isolation
4. **Bind the new KV namespace** (Step 4) — bind it as `CTF_KV`
5. **Deploy** (Step 5)
6. **Add your subdomain** (Step 6) — e.g. `defcon.stargatectf.com`
7. **Register admin & configure** (Steps 7-8)

### Quick reference — what's shared vs. isolated:

| Aspect | Shared? | Notes |
|---|---|---|
| Source code | Yes | Same Git repo, same branch |
| KV data (users, scores, config) | **No** | Each instance has its own KV namespace |
| LLM API keys | **No** | Configured per-instance in Admin panel |
| JWT sessions | **No** | Different `JWT_SECRET` per instance |
| Custom domain | **No** | Each instance gets its own subdomain |

---

## New Workers Builds UI — Interim Setup (2026+)

> **Read this only if Steps 1–5 above don't match what you see in the dashboard.** Cloudflare has been migrating Pages into the unified Workers Builds UI. New projects created in 2026 onwards no longer expose a "Build output directory" field, the old Pages Git-integration flow is gone, and `wrangler deploy` is the default deploy command (which does not work for this project). This section documents the interim workaround in use for `defconsg.stargatectf.com` until the project migrates to [`@opennextjs/cloudflare`](https://opennext.js.org/cloudflare). **Expect this section to be deleted after the OpenNext migration.**

### The two-project pattern

In the new UI you end up with **two** Cloudflare resources for a single live site:

- **Project A — Workers Build runner.** Created when you connect the Git repo. Runs `npx @cloudflare/next-on-pages` and the deploy command. Has no traffic of its own. This is where Build command, Deploy command, and the build API token live.
- **Project B — Pages project.** Created separately with `npx wrangler pages project create <name> --production-branch=master`. This is what the custom domain attaches to, where `CTF_KV` and runtime env vars live, and where the worker actually serves traffic.

Project A builds the artifact and `wrangler pages deploy`'s it into Project B.

### One-time Project B setup (from your laptop)

```bash
npx wrangler login
npx wrangler pages project create star-gate-ctf-<instance> --production-branch=master
```

Then, in the dashboard on **Project B**, configure everything Step 3 / Step 4 / Step 6 describe: `CTF_KV` binding, env vars (under **Production**, not Preview), compatibility flags (`nodejs_compat_v2`, date `2024-09-23`+), and the custom domain.

### Project A build config

| Setting | Value |
|---|---|
| Build command | `npx @cloudflare/next-on-pages` |
| Deploy command | `CLOUDFLARE_API_TOKEN=$CF_DEPLOY_TOKEN npx wrangler pages deploy .vercel/output/static --project-name=star-gate-ctf-<instance> --branch=master` |
| Build API token | A custom API token with **Account → Cloudflare Pages → Edit** + **Account → Account Settings → Read**, scoped to your account |

Three non-obvious details in the deploy command:

1. **`CLOUDFLARE_API_TOKEN=$CF_DEPLOY_TOKEN` inline prefix.** Workers Builds auto-injects a `CLOUDFLARE_API_TOKEN` that is scoped only to Project A itself and **cannot** write to Project B — it will fail with `Authentication error [code: 10000]`. The fix is to add your own token under a non-reserved name (`CF_DEPLOY_TOKEN`) as a build-scoped secret, then shadow the injected one inline on the deploy command. Storing it as `CLOUDFLARE_API_TOKEN` directly does not work; Workers Builds appears to override user-set vars with that exact name.
2. **`--branch=master`.** Without this flag, `wrangler pages deploy` auto-detects the branch from the build container's git state and sometimes sees `HEAD` instead of `master`, which routes the deployment to the Preview environment. The custom domain serves Production, so Preview deploys look like "nothing happened" — wrangler tail will keep showing the old production hash. Pass the flag explicitly.
3. **`--project-name=<instance>`.** Required because the build runs inside Project A's context and wrangler can't infer which Pages project to upload to.

### Gotchas that ate hours

- **Env var changes require a fresh deploy to take effect.** Cloudflare Pages binds env vars to the running worker at deploy time. Editing a variable in the dashboard does nothing until you redeploy. If you change a var and the worker still sees the old value, trigger a retry from Project A's Deployments tab.
- **Variable names are whitespace- and case-sensitive, and the UI hides trailing spaces.** A pasted `AUTH0_ISSUER ` (trailing space) looks identical to `AUTH0_ISSUER` in the UI but is an entirely different key at runtime. If a variable looks set but reads as empty, delete it and retype the name manually.
- **Production vs Preview env var scopes are separate.** Variables you add show up in the list, but if they're scoped to Preview only, the Production deployment (which is what your custom domain serves) won't see them. Verify each var is under **Production**.
- **Build status "Succeeded" does not mean Deploy succeeded.** Workers Builds marks the overall run successful if the build command finished, even when the deploy step errored. Always scroll to the bottom of the build log and look for `✨ Deployment complete!` before trusting the green checkmark.
- **`wrangler pages deployment tail` attaches to the latest Production deployment at invocation time.** It will not auto-follow newer deployments. After any fresh deploy, `Ctrl+C` and re-run the tail command to reattach.

### When to stop using this section

Delete this whole section and update Steps 1–8 once the project migrates to `@opennextjs/cloudflare`. OpenNext is the Cloudflare-recommended replacement for `@cloudflare/next-on-pages` (the existing adapter prints a deprecation warning on every build) and restores the single-project model. Migration involves replacing the adapter, adding `wrangler.jsonc` / `open-next.config.ts`, rewriting `src/lib/cloudflare.ts` around `getCloudflareContext()`, and re-testing every API route under the Workers runtime — not a same-day change, and not one to ship mid-event.

---

## KV Storage Structure

The app stores data under these KV keys:

| Key | Contents |
|---|---|
| `ctf:users` | JSON array of all user accounts (id, email, name, role, scores, levels) |
| `ctf:passwords` | JSON object mapping user IDs to hashed passwords |
| `ctf:system-config` | System configuration (LLM provider, API keys, guardrails config, default model) |

---

## Useful Wrangler Commands

```bash
# Authenticate with Cloudflare
wrangler login

# List KV namespaces
wrangler kv namespace list

# List keys in a namespace
wrangler kv key list --namespace-id=<NAMESPACE_ID>

# Read a key value
wrangler kv key get "ctf:users" --namespace-id=<NAMESPACE_ID>

# Read system config
wrangler kv key get "ctf:system-config" --namespace-id=<NAMESPACE_ID>

# Delete a key (e.g. to reset all users)
wrangler kv key delete "ctf:users" --namespace-id=<NAMESPACE_ID>

# Tail live logs from a deployment
wrangler pages deployment tail --project-name=<PROJECT_NAME>

# Build and deploy
npx @cloudflare/next-on-pages && wrangler pages deploy .vercel/output/static --project-name=<PROJECT_NAME>
```

---

## Troubleshooting

### Viewing Real-time Logs

To stream live logs from your deployment (useful for debugging Auth0, KV, and API errors):

1. Go to **Workers & Pages → your project → Deployments**
2. Click on the active deployment
3. Click **Functions**
4. Scroll down to the **Real-time Logs** section (below KV namespace bindings)
5. Click **Begin log stream**

All `console.error` and `console.log` output from your edge functions will appear here in real time.

| Issue | Solution |
|---|---|
| **500 error on all pages** | Check that `CTF_KV` binding exists in Settings → Bindings |
| **"KV not found" in logs** | The binding name must be exactly `CTF_KV` (case-sensitive) |
| **Login doesn't work** | Verify `JWT_SECRET` is set in environment variables |
| **Admin button not showing** | Log in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`; don't register that address. If it was registered as a player on an older version, delete its `ctf:user-email:{email}` key from KV, then log in again |
| **LLM calls failing** | Go to Admin panel, verify API key, click Test Connection |
| **Build fails** | Ensure `nodejs_compat_v2` compatibility flag is set |
| **OAuth not working** | Set `NEXT_PUBLIC_AUTH_PROVIDER=auth0` and configure Auth0 variables. Ensure `AUTH0_ISSUER` includes `https://` |
| **Auth0 "access_denied"** | Verify `AUTH0_CLIENT_SECRET` is set correctly. Try deleting and re-creating the env var |
| **Env var changes not taking effect** | Delete the variable and re-create it, then redeploy. Cloudflare can cache old values |
| **Old data from previous deploy** | If reusing a KV namespace, old config may reference renamed fields. Delete `ctf:system-config` and reconfigure in Admin |
| **CORS errors on guardrails** | Guardrails calls go through `/api/guardrails` server proxy — ensure you're not calling CalypsoAI directly from the browser |

### Build Command Reference

```bash
# Full build for Cloudflare Pages
npx @cloudflare/next-on-pages

# Output goes to: .vercel/output/static
# This directory is what gets deployed
```

### Compatibility Settings

These must be set in the Pages project settings:

| Setting | Value |
|---|---|
| Compatibility date | `2024-09-23` or later |
| Compatibility flags | `nodejs_compat_v2` |
