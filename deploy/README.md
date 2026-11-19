# Deploying GymPin to your server — step by step

**You never clone anything on the server.** GitHub builds the apps and sends them to the server.
You only copy one folder (`deploy/`) there once, and run one setup script.

Unless a step says otherwise, run the commands **on your laptop**, in the backend folder.
Replace `IP` with your server's IP address everywhere.

---

## Step 1 — Push the deploy files to GitHub (laptop)

Commit the new files (`Dockerfile`, `.dockerignore`, `deploy/`, `.github/`) in **gym-api**, and
(`Dockerfile`, `.dockerignore`, `.github/`, `next.config.ts`) in **gym-web**. Then push `master` in
both repos.

Nothing is deployed yet: GitHub skips the deploy until Step 6 is done. You'll only see the tests run.

## Step 2 — Copy the deploy folder to the server (laptop)

```sh
cd ~/Documents/Gym.Rw/backend
scp -r deploy root@IP:/root/
```

## Step 3 — Run the setup script on the server (laptop)

```sh
ssh root@IP 'bash /root/deploy/server-setup.sh'
```

It takes 3–5 minutes. It installs Docker, the firewall and the rest. At the end it prints:

```
Server ready. The site will be https://1-2-3-4.sslip.io
```

**Write that address down.** It's your site.

## Step 4 — Add the database and bucket settings (on the server)

```sh
ssh root@IP
nano /opt/gympin/api.env
```

Change these lines and leave everything else as it is:

```
DATABASE_URL=postgresql://postgres.YOURREF:YOURPASSWORD@aws-0-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require
S3_BUCKET=your-bucket-name
S3_REGION=eu-central-1
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
```

- Copy the database URL from Supabase → **Connect** → **Session pooler**, and use port **5432**.
- Save with **Ctrl+O**, then **Enter**. Quit with **Ctrl+X**.
- Type `exit` to go back to your laptop.

## Step 5 — Make a key GitHub can use to log in to the server (laptop)

```sh
ssh-keygen -t ed25519 -N '' -C gympin-ci -f ~/.ssh/gympin-ci
ssh-copy-id -i ~/.ssh/gympin-ci.pub root@IP
```

The second command asks for your server password, or uses your usual key, one last time.

## Step 6 — Give the key and IP to GitHub (browser)

Do this **twice**: once in the **gym-api** repo and once in the **gym-web** repo.

1. On github.com, open the repo → **Settings** → **Secrets and variables** → **Actions**.
2. Click **New repository secret**. Name: `SERVER_IP`. Value: your IP. Save.
3. Click **New repository secret** again. Name: `SSH_KEY`. Value: the private key. To copy it,
   run this on your laptop and then paste:

   ```sh
   pbcopy < ~/.ssh/gympin-ci
   ```

   Paste all of it, including the `-----BEGIN` and `-----END` lines. Save.

## Step 7 — Deploy the API first (browser)

1. In **gym-api**, open the **Actions** tab.
2. Click **Test and deploy** on the left, then **Run workflow**, pick branch `master`, and click
   **Run workflow**.
3. Wait for both parts (test, deploy) to go green. It takes about 5–10 minutes.

## Step 8 — Then deploy the web app (browser)

Same as Step 7, in **gym-web**: **Actions** → **Check and deploy** → **Run workflow** → `master`.

## Step 9 — Check it works (browser)

- `https://YOUR-ADDRESS.sslip.io/api/health` shows `{"ok":true}`.
- `https://YOUR-ADDRESS.sslip.io` shows the GymPin sign-in page.

The first visit can take a few seconds while the HTTPS certificate is created.

**From now on, every push to `master` deploys automatically.** You don't need to repeat any of this.

---

## If something goes wrong

Look at the red step in GitHub's Actions tab first. Then, on the server:

```sh
ssh root@IP
cd /opt/gympin
docker compose ps                   # which containers are running
docker compose logs --tail 100 api  # the API's recent logs (or: web, caddy)
```

| Problem | Fix |
|---|---|
| Deploy fails at "Migrating the database" | `DATABASE_URL` is wrong. Fix it (Step 4), then re-run Step 7. |
| `Permission denied (publickey)` in Actions | `SSH_KEY` is incomplete, or Step 5 was skipped. |
| The site doesn't open | Wait a minute, then run `docker compose logs caddy`. |
| You changed `api.env` | `cd /opt/gympin && docker compose restart api` |

**Go back to the previous version:**

```sh
cd /opt/gympin
docker tag gym-api:previous gym-api:current && docker compose up -d api
```

## Later: a real domain

1. Point the domain's A record at the server's IP.
2. On the server, put `SITE_DOMAIN=app.example.com` in `/opt/gympin/.env`.
3. In `/opt/gympin/api.env`, use `https://app.example.com` for `WEB_ORIGIN` and `PUBLIC_API_URL`.
4. Run `cd /opt/gympin && docker compose up -d caddy api`.
5. In gym-web → Settings → Secrets and variables → Actions → **Variables**, add
   `SITE_URL` = `https://app.example.com`, then re-run Step 8.
