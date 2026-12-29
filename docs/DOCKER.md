# Docker Deployment Guide (Ubuntu / Linux)

Deploy the Star Gate CTF to any Ubuntu or Linux server using Docker. This guide covers single-server deployment with Docker Compose, reverse proxy setup for HTTPS, and production hardening.

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Prerequisites](#prerequisites)
3. [Step 1 — Clone the Repository](#step-1--clone-the-repository)
4. [Step 2 — Configure Environment Variables](#step-2--configure-environment-variables)
5. [Step 3 — Build and Start](#step-3--build-and-start)
6. [Step 4 — Create the Admin Account](#step-4--create-the-admin-account)
7. [Step 5 — Configure LLM & Guardrails (Admin Panel)](#step-5--configure-llm--guardrails-admin-panel)
8. [Step 6 — Reverse Proxy with Caddy (HTTPS)](#step-6--reverse-proxy-with-caddy-https)
9. [Data Persistence](#data-persistence)
10. [Managing the Deployment](#managing-the-deployment)
11. [Deploying Multiple Instances](#deploying-multiple-instances)
12. [Troubleshooting](#troubleshooting)

---

## Architecture Overview

```
User Browser ──► Caddy (HTTPS) ──► Docker Container (Next.js :3000)
                                          │
                                          ├──► In-Memory KV Store
                                          ├──► Anthropic API (Claude)
                                          ├──► Google Gemini API
                                          ├──► xAI API (Grok)
                                          └──► CalypsoAI / F5 Guardrails API
```

- **Docker** runs the Next.js application in standalone mode.
- **In-memory KV** stores user accounts, scores, and system configuration (replaces Cloudflare KV).
- **Caddy** (optional) provides automatic HTTPS via Let's Encrypt.

> **Important:** The Docker deployment uses an in-memory KV store. All data (users, scores, config) lives in the container's memory and is **lost on container restart**. See [Data Persistence](#data-persistence) for details and workarounds.

---

## Prerequisites

| Requirement | Install Command |
|---|---|
| **Ubuntu 20.04+** (or any Linux with Docker support) | — |
| **Docker Engine** | See [Install Docker Engine](https://docs.docker.com/engine/install/ubuntu/) |
| **Docker Compose** (v2+) | Included with Docker Engine on modern installs |
| **Git** | `sudo apt install git` |
| **A domain name** (for HTTPS) | Optional, but recommended for production |

### Verify Docker is installed

```bash
docker --version    # Docker version 24+ recommended
docker compose version   # Docker Compose v2+
```

---

## Step 1 — Clone the Repository

```bash
cd /opt   # or wherever you keep your apps
git clone https://github.com/therealnoof/inference-security-ctf.git
cd inference-security-ctf
```

---

## Step 2 — Configure Environment Variables

Create a `.env` file in the project root:

```bash
cp .env.example .env
```

Edit `.env` with your settings:

```bash
nano .env
```

**Required variables:**

```env
# Authentication
JWT_SECRET=<generate with: openssl rand -base64 32>
ADMIN_EMAIL=admin@yourdomain.com
ADMIN_PASSWORD=your-secure-admin-password

# Auth mode (use "basic" for email/password login)
NEXT_PUBLIC_AUTH_PROVIDER=basic
```

**Optional — Auth0 (for Google/GitHub OAuth):**

```env
NEXT_PUBLIC_AUTH_PROVIDER=auth0
AUTH0_CLIENT_ID=your-auth0-client-id
AUTH0_CLIENT_SECRET=your-auth0-client-secret
AUTH0_ISSUER=https://your-tenant.auth0.com
NEXTAUTH_URL=https://ctf.yourdomain.com
```

> **Note:** LLM API keys (Anthropic, Gemini, xAI) and F5 Guardrails keys are **not** set as environment variables. They are configured through the Admin Panel UI after deployment.

---

## Step 3 — Build and Start

### Using Docker Compose (recommended)

```bash
# Build and start in the background
docker compose up -d --build

# Verify it's running
docker compose ps

# Check logs
docker compose logs -f ctf-app
```

The app will be available at `http://<your-server-ip>:3000`.

### Using Docker directly (alternative)

```bash
# Build the image
docker build -t stargate-ctf:latest .

# Run the container
docker run -d \
  --name stargate-ctf \
  --restart unless-stopped \
  -p 3000:3000 \
  --env-file .env \
  -e NODE_ENV=production \
  -e NEXT_TELEMETRY_DISABLED=1 \
  stargate-ctf:latest

# Verify
docker ps
docker logs -f stargate-ctf
```

---

## Step 4 — Create the Admin Account

1. Open `http://<your-server-ip>:3000/login` in your browser (**don't** register this account)
2. Log in with the `ADMIN_EMAIL` and `ADMIN_PASSWORD` you set in `.env`
3. The first login creates the account with the `superadmin` role
4. You should see the **Admin** button in the top menu bar

> `ADMIN_EMAIL` is reserved and can't be registered. Every registered account gets the default `player` role.

---

## Step 5 — Configure LLM & Guardrails (Admin Panel)

1. Click **Admin** in the top menu bar
2. In the **Provider Settings** section:
   - Select your LLM provider (Anthropic, Google Gemini, or xAI)
   - Enter the API key
   - Choose the model
   - Click **Test Connection** to verify
   - Click **Save Configuration**
3. (Optional) In the **Guardrails** section:
   - Enter your F5/CalypsoAI API key
   - Click **Test Connection** to verify
   - Click **Save Configuration**
4. Toggle **Enable System Keys** to activate

Once enabled, all players use the admin-configured LLM — they don't need their own API keys.

---

## Step 6 — Reverse Proxy with Caddy (HTTPS)

For production, put Caddy in front to handle HTTPS automatically.

### Install Caddy

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install caddy
```

### Configure Caddy

```bash
sudo nano /etc/caddy/Caddyfile
```

```
ctf.yourdomain.com {
    reverse_proxy localhost:3000
}
```

Replace `ctf.yourdomain.com` with your actual domain. Make sure the domain's DNS A record points to your server's IP.

```bash
sudo systemctl restart caddy
```

Caddy automatically provisions a Let's Encrypt TLS certificate. Your site is now live at `https://ctf.yourdomain.com`.

### Alternative: Nginx

If you prefer Nginx:

```bash
sudo apt install nginx
sudo nano /etc/nginx/sites-available/stargate-ctf
```

```nginx
server {
    listen 80;
    server_name ctf.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/stargate-ctf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl restart nginx

# Add HTTPS with Certbot
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d ctf.yourdomain.com
```

---

## Data Persistence

### Current behavior

The Docker deployment uses an **in-memory KV store**. This means:

| Event | Data Impact |
|---|---|
| Container restart / redeploy | All data lost (users, scores, config) |
| `docker compose down` + `up` | All data lost |
| App crash + auto-restart | All data lost |

This is fine for **workshops, demos, and short-lived CTF events** where you don't need data to survive restarts.

### Workarounds

**1. Keep the container running.** Avoid unnecessary restarts during an event:

```bash
# Update config without restarting
docker compose exec ctf-app sh   # access the running container

# Use restart policy to survive host reboots
# (already set in docker-compose.yml: restart: unless-stopped)
```

**2. Pre-configure before the event.** Set up admin account and LLM keys, then leave the container running for the duration of the event.

**3. Export user data periodically.** Use the Admin panel to monitor scores. Take screenshots of the leaderboard as a backup.

---

## Managing the Deployment

### Common commands

```bash
# Start
docker compose up -d

# Stop (data is lost!)
docker compose down

# Restart
docker compose restart

# Rebuild after code changes
docker compose up -d --build

# View logs
docker compose logs -f ctf-app

# View logs (last 100 lines)
docker compose logs --tail 100 ctf-app

# Check health
docker compose ps

# Shell into the running container
docker compose exec ctf-app sh
```

### Updating to latest code

```bash
cd /opt/inference-security-ctf
git pull origin master
docker compose up -d --build
```

> **Warning:** Rebuilding restarts the container, which resets all in-memory data.

---

## Deploying Multiple Instances

To run separate instances (e.g., different events or tracks):

```bash
# Copy the project
cp -r inference-security-ctf inference-security-ctf-event2
cd inference-security-ctf-event2

# Edit .env with different settings
nano .env
# - Different ADMIN_EMAIL / ADMIN_PASSWORD
# - Different JWT_SECRET (important for session isolation)
```

Edit `docker-compose.yml` to use a different port:

```yaml
ports:
  - "3001:3000"   # Map to a different host port
```

```bash
docker compose up -d --build
```

Then add another entry in your Caddyfile:

```
event2.yourdomain.com {
    reverse_proxy localhost:3001
}
```

| Aspect | Shared? | Notes |
|---|---|---|
| Source code | Yes | Same repo (or separate copies) |
| User data | **No** | Each container has its own in-memory KV |
| LLM API keys | **No** | Configured per-instance in Admin panel |
| JWT sessions | **No** | Different `JWT_SECRET` per instance |
| Domain | **No** | Each instance gets its own subdomain |

---

## Troubleshooting

| Issue | Solution |
|---|---|
| **Container won't start** | Check logs: `docker compose logs ctf-app` |
| **Port 3000 already in use** | Change the port mapping in `docker-compose.yml` or stop the conflicting process |
| **Login doesn't work** | Verify `JWT_SECRET` is set in `.env` |
| **Admin button not showing** | Log in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`; don't register that address. If it was registered as a player on an older version, restart the container (this clears all data), then log in again |
| **LLM calls failing** | Go to Admin panel, verify API key, click Test Connection |
| **"Cannot find module" errors** | Rebuild: `docker compose up -d --build` |
| **502 Bad Gateway from Caddy/Nginx** | Container may not be running. Check `docker compose ps` |
| **Data disappeared** | Container was restarted. In-memory KV does not persist. See [Data Persistence](#data-persistence) |
| **Health check failing** | App may still be starting (40s grace period). Wait and check logs |

### Firewall setup (if needed)

```bash
# Allow HTTP and HTTPS
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp

# If accessing directly without reverse proxy
sudo ufw allow 3000/tcp
```

### Check resource usage

```bash
docker stats stargate-ctf
```

The app is lightweight — 256MB RAM and 1 vCPU is typically sufficient for small to medium events.
