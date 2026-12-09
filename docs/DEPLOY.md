# Deploying Vesica

Vesica is one Node.js process plus a data directory. Anything that can run Node 22.13+ and keep a directory between restarts can host it.

## 1. On your own computer

```bash
npm install
npm start
```

It listens on `127.0.0.1:3000` by default, so only your machine can reach it. This is the right setup for private, single-investigator work.

## 2. On a server with Docker and automatic HTTPS

You need a server with Docker, and a domain name whose DNS points at it.

```bash
git clone <your repository> vesica && cd vesica
cp .env.example .env
```

Edit `.env`:

```
APP_SECRET=<output of: openssl rand -hex 32>
PUBLIC_URL=https://vesica.example.org
DOMAIN=vesica.example.org
COOKIE_SECURE=1
TRUST_PROXY=1
REPO_URL=https://github.com/<you>/vesica
```

Then:

```bash
docker compose up -d
```

`docker-compose.yml` runs Vesica and [Caddy](https://caddyserver.com), which obtains and renews a TLS certificate for `DOMAIN` automatically. Vesica itself is not exposed to the internet directly.

Open `https://vesica.example.org`, create the administrator account, and if you want to choose who joins, set `ALLOW_REGISTRATION=0` and run `docker compose up -d` again after creating the accounts you need.

## 3. Without Docker (systemd)

```bash
sudo useradd --system --home /opt/vesica vesica
sudo git clone <your repository> /opt/vesica && cd /opt/vesica
sudo -u vesica npm ci --omit=dev
```

`/etc/systemd/system/vesica.service`:

```ini
[Unit]
Description=Vesica OSINT workspace
After=network.target

[Service]
User=vesica
WorkingDirectory=/opt/vesica
EnvironmentFile=/opt/vesica/.env
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/index.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/vesica/data
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now vesica
```

Put Caddy or nginx in front for HTTPS. A minimal Caddyfile is included in this repository.

## Backups

Everything lives in `DATA_DIR`:

- `vesica.db` (plus `-wal` and `-shm` while running): accounts, cases, discussions, audit log
- `blobs/`: original files, named by SHA-256
- `secret.key`: only if you did not set `APP_SECRET`

Back up with SQLite's online backup so you never copy a half-written file:

```bash
sqlite3 data/vesica.db ".backup 'backup/vesica-$(date +%F).db'"
rsync -a data/blobs/ backup/blobs/
```

Keep `APP_SECRET` (or `secret.key`) with your backups. Without it, stored AI keys cannot be decrypted; users would simply re-enter them.

## Upgrading

```bash
git pull && npm ci --omit=dev && sudo systemctl restart vesica
# or: docker compose build && docker compose up -d
```

Database migrations run automatically on start.

## Hardening checklist

- [ ] HTTPS in front, `COOKIE_SECURE=1`, `TRUST_PROXY=1`
- [ ] `APP_SECRET` set and backed up
- [ ] `ALLOW_REGISTRATION=0` unless you run an open community server
- [ ] Disk encryption on the host (case data is stored unencrypted inside SQLite)
- [ ] Regular backups tested by restoring them
- [ ] Outbound firewall: the server only needs to reach the public web, never your internal network
- [ ] Keep Node and dependencies updated (`npm audit`)
