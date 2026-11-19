# Deploying GymPin (Vultr)

One server per environment. Each runs three containers: **Caddy** (HTTPS, routing), the **API** and
the **web** app. The database is Supabase and images go to a private S3/R2 bucket, so the server
holds no data: it can be replaced at any time.

```
browser / mobile app ──HTTPS──▶ Caddy ─┬─ /api/* ──▶ api:4000 ──▶ Supabase, S3
                                       └─ else   ──▶ web:3100 ──(server components)──▶ api:4000
```

Pushing `dev_2` deploys **staging**, merging into `master` deploys **production**. This applies to both
repos (`gym-api`, `gym-web`). CI runs the tests, builds the Docker image, copies it to the server
over SSH and runs `deploy.sh`. That script applies migrations, swaps the container, and goes back
to the previous image if the new one isn't healthy within about 2 minutes.

## 1. Create the server

Vultr → Deploy → **Cloud Compute (Shared CPU)**, **Frankfurt** (close to Supabase `eu-central-1`),
**Ubuntu 24.04**, and add your SSH key on that screen.

| | Plan | ~Cost |
|---|---|---|
| Staging | 1 vCPU / 1 GB (with the 2 GB swap the setup adds) | $6/mo |
| Production | 1 vCPU / 2 GB | $12/mo |

Turning on Vultr's automatic backups isn't needed, because the server holds no data.

## 2. DNS

Add an A record for the environment's domain, for example `staging.gympin.app` → the server's IP.
If you have no domain yet, `<ip-with-dashes>.sslip.io` (e.g. `203-0-113-7.sslip.io`) works with HTTPS.

## 3. Set up the server (once)

From this repo:

```sh
scp -r deploy root@SERVER_IP:/root/
ssh root@SERVER_IP 'bash /root/deploy/server-setup.sh'
```

## 4. A deploy key for CI

On your laptop:

```sh
ssh-keygen -t ed25519 -N '' -C gympin-ci-staging -f ~/.ssh/gympin-ci-staging
ssh root@SERVER_IP "cat >> /home/deploy/.ssh/authorized_keys" < ~/.ssh/gympin-ci-staging.pub
ssh-keyscan -t ed25519 SERVER_IP          # → DEPLOY_KNOWN_HOSTS
```

## 5. Fill in the settings on the server

```sh
ssh root@SERVER_IP
cd /opt/gympin
echo 'SITE_DOMAIN=staging.gympin.app' > .env
nano api.env          # template: deploy/api.env.example — DB URL, secrets, bucket keys
nano web.env
```

Generate `MEDIA_SIGNING_SECRET` and `MEMBER_CARD_SECRET` with `openssl rand -hex 32`. Use different
values in each environment. After the first real users, never change `MEMBER_CARD_SECRET`: changing
it signs every app card out.

**Staging:** use its own Supabase project and its own bucket or keys, leave Twilio empty (messages
are only logged), and set `MAILJET_SANDBOX=true`.

## 6. GitHub environments

In **both** repos: Settings → Environments → **staging** (later also **production**). Add:

| Kind | Name | Value |
|---|---|---|
| Secret | `DEPLOY_HOST` | server IP |
| Secret | `DEPLOY_SSH_KEY` | contents of `~/.ssh/gympin-ci-staging` (the private key) |
| Secret | `DEPLOY_KNOWN_HOSTS` | the `ssh-keyscan` line |
| Variable (gym-web only) | `SITE_URL` | `https://staging.gympin.app` |

For production, add required reviewers on the **production** environment, so a merge into
`master` waits for your approval.

## 7. First deploy

Push `dev_2` in **gym-api** first: it migrates the database and starts Caddy. Then push `dev_2` in
**gym-web**. Open `https://staging.gympin.app` and check that `/api/health` returns `{"ok":true}`.

Mobile builds for staging: `EXPO_PUBLIC_API_URL=https://staging.gympin.app/api`.

## Day to day

```sh
ssh deploy@SERVER_IP
cd /opt/gympin
docker compose ps
docker compose logs -f api              # or web, caddy
docker compose restart api              # after editing api.env
```

**Roll back by hand:**

```sh
docker tag gym-api:previous gym-api:current && docker compose up -d api
```

Migrations aren't undone by a rollback, so keep them additive: add columns first and remove them
in a later release.

**Change the domain or Caddyfile:** edit `.env` or `Caddyfile`, then run `docker compose up -d caddy`.

**Re-run a deploy:** Actions → the workflow → **Run workflow** on `dev_2`.
