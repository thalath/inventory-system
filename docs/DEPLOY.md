# Staging & Production VPS Deployment Guide

This guide bootstraps a single Linux VPS (Ubuntu 24.04 LTS / Debian 12) running the full Inventory Management System (IMS) stack via **Docker Compose** and **Caddy 2 auto-TLS**, deployed automatically over SSH from GitHub Actions ([deploy-staging.yml](../.github/workflows/deploy-staging.yml)).

---

## 1. Prerequisites

- **Linux VPS:** 2 vCPU / 4 GB RAM / 40+ GB SSD (Ubuntu 24.04 LTS recommended).
- **Domain / DNS:** Create a DNS **A record** pointing your staging hostname (for example, `staging.example.com`) to the VPS public IPv4 address. Wait until `dig +short staging.example.com` resolves to the VPS IP before starting Caddy so Let's Encrypt ACME verification succeeds.
- **GitHub Repository Access:** The repository must be pushed to GitHub (`main` branch).

---

## 2. VPS Bootstrap Checklist

Run the steps below on the VPS as `root` (or a sudo user).

### 2.1 Create a Non-Root Deploy User
```bash
adduser --disabled-password --gecos "" deploy
usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh
chmod 700 /home/deploy/.ssh
```

Generate a dedicated Ed25519 SSH key pair for GitHub Actions (on your local workstation, not on the VPS):
```bash
ssh-keygen -t ed25519 -C "github-actions-ims-staging" -f ~/.ssh/ims_staging_deploy -N ""
```

Append the **public key** (`ims_staging_deploy.pub`) to `/home/deploy/.ssh/authorized_keys` on the VPS:
```bash
cat >> /home/deploy/.ssh/authorized_keys <<'EOF'
<PASTE ims_staging_deploy.pub HERE>
EOF
chown -R deploy:deploy /home/deploy/.ssh
chmod 600 /home/deploy/.ssh/authorized_keys
```

### 2.2 Configure Firewall (UFW — Ports `22`, `80`, `443` Only)
```bash
apt-get update && apt-get install -y ufw git ca-certificates curl
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
ufw status verbose
```

> Do **not** open port `5432`, `5433`, `3000`, or `8000` in UFW. In `docker-compose.prod.yml`, PostgreSQL, FastAPI, and Next.js are internal-only and reachable solely through Caddy over HTTPS.

### 2.3 Install Docker Engine & Docker Compose v2 Plugin
```bash
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "${VERSION_CODENAME}") stable" \
  > /etc/apt/sources.list.d/docker.list

apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
usermod -aG docker deploy
systemctl enable --now docker
docker compose version
```

---

## 3. Clone Repository & Configure Server `.env`

Switch to the `deploy` user and clone the repository to `/opt/inventory-system`:

```bash
sudo mkdir -p /opt/inventory-system
sudo chown deploy:deploy /opt/inventory-system
sudo -iu deploy

git clone https://github.com/thalath/inventory-system.git /opt/inventory-system
cd /opt/inventory-system
```

*(If the repository is private, configure a read-only GitHub Deploy Key for the `deploy` user and clone over SSH.)*

Create `/opt/inventory-system/.env` with strong production secrets (never commit `.env`):

```bash
cat > /opt/inventory-system/.env <<'EOF'
ENV=production

# PostgreSQL 16 (internal Docker network only)
POSTGRES_DB=inventory
POSTGRES_USER=inventory
POSTGRES_PASSWORD=REPLACE_WITH_STRONG_RANDOM_PASSWORD

# CORS & Frontend
CORS_ORIGINS=https://staging.example.com
NEXT_PUBLIC_API_BASE_URL=/api/v1

# Auth & Session Cookies (M1+)
# Generate JWT_SECRET_KEY with: openssl rand -hex 32 (at least 32 bytes)
JWT_SECRET_KEY=REPLACE_WITH_STRONG_RANDOM_SECRET_AT_LEAST_32_BYTES
JWT_ACCESS_TOKEN_EXPIRE_MINUTES=15
REFRESH_TOKEN_EXPIRE_DAYS=7
COOKIE_SECURE=true

# Caddy auto-TLS domain (must match DNS A-record)
SITE_ADDRESS=staging.example.com
EOF

chmod 600 /opt/inventory-system/.env
```

Generate strong random values for `POSTGRES_PASSWORD` and `JWT_SECRET_KEY` with:
```bash
openssl rand -base64 32
openssl rand -hex 32
```

> **Note:** Always set `COOKIE_SECURE=true` in staging and production so the HTTP-only refresh cookie is only transmitted over HTTPS.

---

## 4. Configure GitHub Repository Secrets

In GitHub, navigate to **Settings → Secrets and variables → Actions → Repository secrets** and add:

| Secret | Example / Description |
| :--- | :--- |
| `STAGING_HOST` | `203.0.113.10` (VPS public IP or hostname) |
| `STAGING_USER` | `deploy` |
| `STAGING_SSH_KEY` | Full contents of private key `~/.ssh/ims_staging_deploy` |
| `STAGING_DOMAIN` | `staging.example.com` (must match `SITE_ADDRESS` in VPS `.env`) |

Optional repository variable (under **Variables** tab):
- `STAGING_APP_DIR` — defaults to `/opt/inventory-system` if unset.

---

## 5. Deploy & Verify

### Automated Deploy (GitHub Actions)
- Pushing to `main` runs [ci.yml](../.github/workflows/ci.yml); once CI passes, [deploy-staging.yml](../.github/workflows/deploy-staging.yml) runs automatically.
- You can also trigger a deploy manually via **Actions → Deploy Staging → Run workflow**.

### Manual First-Time Smoke Test on the VPS (Optional)
```bash
cd /opt/inventory-system
docker compose -f docker-compose.yml -f docker-compose.prod.yml build
docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm migrate
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --remove-orphans
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
```

### Verification Commands
```bash
curl -sf https://<STAGING_DOMAIN>/api/v1/health/ready
```
Expected response (`200 OK` over valid Caddy-issued HTTPS):
```json
{"status":"ok","db":"ok","org_name":"Default Organization","base_currency":"USD"}
```

Open `https://<STAGING_DOMAIN>` in a browser and confirm the green **Operational** status page displays API status, DB status, organization name, and base currency.

### Optional One-Time Staging Demo Seed (M1+)
To populate the staging environment with the demo users (`admin@ims.local`, `manager@ims.local`, `staff@ims.local`), two active locations (`WH-MAIN`, `STORE-01`), and sample SKU variants, run the idempotent seed script once inside the `backend` container with a strong password:

```bash
cd /opt/inventory-system
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec \
  -e SEED_DEFAULT_PASSWORD='REPLACE_WITH_STAGING_DEMO_PASSWORD' \
  backend python scripts/seed_dev.py
```

> **Security note:** Never leave the default development password (`ChangeMe123!`) on an internet-facing staging server; always pass a unique `SEED_DEFAULT_PASSWORD` and do not run `seed_dev.py` against production data.

After seeding, you can walk through the M1 demo at `https://<STAGING_DOMAIN>/login`:
- Log in as `staff@ims.local` and verify deducting below zero is blocked (`409 NEGATIVE_STOCK_BLOCKED`) with no override option.
- Log in as `manager@ims.local`, receive stock on `/movements/receive` (confirming MWA recalculation), transfer stock atomically between `WH-MAIN` and `STORE-01` on `/movements/transfer`, execute a reason-coded adjustment on `/movements/adjust`, and execute a negative-stock override with a mandatory reason.

---

## 6. Operations & Troubleshooting

- **View service logs:**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f caddy backend frontend
  ```
- **Check TLS certificate issuance:** Inspect `caddy` logs for ACME/Let's Encrypt errors (most commonly caused by DNS propagation delay or ports `80`/`443` blocked by cloud provider security groups).
- **Safe restart (preserves PostgreSQL and TLS cert volumes):**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
  ```
  > **Warning:** Never run `docker compose down -v` in staging or production — `-v` deletes the PostgreSQL database volume and Caddy TLS certificate volumes.
