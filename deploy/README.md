# Deploying GymPin (one Vultr server)

The server runs three containers: **Caddy** (HTTPS), the **API** and the **web** app. The database
is Supabase and images go to S3, so the server holds no data.

```
browser / app ──HTTPS──▶ Caddy ─┬─ /api/* ──▶ api ──▶ Supabase, S3
                                └─ else   ──▶ web
```

With no domain, the site is `https://<ip-with-dashes>.sslip.io`, a free name that points at the IP
and gets a real HTTPS certificate. A push to `dev_2` in either repo tests and deploys that app.

## Set up (once)

**1. Prepare the server** (Ubuntu 24.04), from this repo:

```sh
scp -r deploy root@IP:/root/
ssh root@IP 'bash /root/deploy/server-setup.sh'
```

The script prints the site address and creates `/opt/gympin/api.env`, with the address and the
secrets already filled in.

**2. Add the database and bucket:**

```sh
ssh root@IP nano /opt/gympin/api.env
```

Set `DATABASE_URL` (Supabase session pooler, port 5432), `S3_BUCKET`, `S3_REGION`,
`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.

**3. Give GitHub a key to the server:**

```sh
ssh-keygen -t ed25519 -N '' -C gympin-ci -f ~/.ssh/gympin-ci
ssh root@IP "cat >> /root/.ssh/authorized_keys" < ~/.ssh/gympin-ci.pub
```

**4. In both repos** (`gym-api`, `gym-web`), go to Settings → Secrets and variables → Actions and add
these repository secrets:

| Secret | Value |
|---|---|
| `SERVER_IP` | the server's IP |
| `SSH_KEY` | contents of `~/.ssh/gympin-ci` (the private key) |

**5. Push `dev_2` in gym-api first, then in gym-web.** Open the address the setup printed;
`/api/health` should answer `{"ok":true}`.

Mobile builds: `EXPO_PUBLIC_API_URL=https://<ip-with-dashes>.sslip.io/api`.

## Day to day

```sh
ssh root@IP
cd /opt/gympin
docker compose ps
docker compose logs -f api              # or web, caddy
docker compose restart api              # after editing api.env
```

Each deploy runs the migrations first, and stops if they fail. If the new version isn't healthy
within about 2 minutes, it goes back to the previous one. To roll back by hand:
`docker tag gym-api:previous gym-api:current && docker compose up -d api`. A rollback doesn't undo
migrations, so keep them additive.

## Later: a real domain

1. Point the domain's A record at the server.
2. Put `SITE_DOMAIN=app.example.com` in `/opt/gympin/.env`.
3. Use the new address for `WEB_ORIGIN` and `PUBLIC_API_URL` in `api.env`.
4. Add the repository variable `SITE_URL=https://app.example.com` in gym-web.
5. Run `docker compose up -d caddy api` and push gym-web again.
