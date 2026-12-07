# Staging deployment

Staging lives at **https://attendance.staging.genie.genierealty.co**, on the
Hostinger VPS that already serves the other Genie sites through Caddy.

Nothing here touches those sites. The app runs as its own PM2 process on a port
of its own, and Caddy routes to it from a config file of its own.

---

## How it fits together

```
phone / browser
      │  https://attendance.staging.genie.genierealty.co
      ▼
   Caddy :443          ← Let's Encrypt certificate, renewed on its own
      │  reverse_proxy 127.0.0.1:5050
      ▼
   PM2 → node backend/src/server.js       (NODE_ENV=production)
      ├── /api/*            the Express API
      ├── /socket.io        the live attendance feed
      └── everything else   frontend/dist, the built SPA
      │
      ▼
   Supabase (staging project)
```

One process serves the API *and* the built frontend — that is what
`backend/src/app.js` does when `NODE_ENV=production`. So there is one origin,
one certificate, and no CORS. It also means the camera and geolocation the
attendance flow needs are available without a single warning to click past,
which is not true of the local-network HTTPS setup.

| | |
|---|---|
| Domain | `attendance.staging.genie.genierealty.co` (already covered by the `*.staging.genie` wildcard A record — no DNS change needed) |
| Server path | `/srv/genie-attendance-staging` |
| Internal port | `5050` |
| Process | `genie-attendance-staging` (PM2, fork mode, one instance) |
| Caddy config | `/etc/caddy/sites/attendance.staging.genie.genierealty.co.caddy` |
| Secrets | `/srv/genie-attendance-staging/backend/.env` — chmod 600, never committed |

---

## First time

### 1. Let the server accept the deploy key

On your machine the key pair is already at `~/.ssh/genie_staging`. The server
has not been told about it yet. In **hPanel → VPS → SSH keys → Manage**, add
the public half:

```powershell
Get-Content $HOME\.ssh\genie_staging.pub
```

### 2. Bootstrap

```bash
ssh -i ~/.ssh/genie_staging root@<vps-ip>
git clone https://github.com/md-khalid-genie/AttendenceGenie.git /srv/genie-attendance-staging
bash /srv/genie-attendance-staging/deploy/bootstrap-staging.sh
```

It installs Node, PM2 and the dependencies, generates the three JWT secrets,
builds the SPA, writes the Caddy site file and reloads Caddy.

It will stop once, on purpose, to ask for the Supabase connection — it will not
start an app that would only crash-loop against a database that isn't there.
Fill in the three `__FILL_ME__` lines and run it again:

```bash
nano /srv/genie-attendance-staging/backend/.env
bash /srv/genie-attendance-staging/deploy/bootstrap-staging.sh
```

> **Give staging its own Supabase project.** Pointed at production, a test
> payroll run writes to real employee records. Apply
> `backend/supabase/migrations/001…009` to it, then `npm --prefix backend run seed`.

The script is safe to run as many times as you like.

### 3. Make pushes deploy themselves

**Repository → Settings → Secrets and variables → Actions:**

| Secret | Value |
|---|---|
| `STAGING_HOST` | the VPS IP |
| `STAGING_USER` | `root` |
| `STAGING_SSH_KEY` | the **private** key — `Get-Content $HOME\.ssh\genie_staging` |
| `STAGING_KNOWN_HOSTS` | `ssh-keyscan <vps-ip>` — optional but worth it; without it the runner trusts whichever host answers |

From then on every push to `main` deploys, and the workflow fails loudly if
staging does not answer over HTTPS afterwards.

---

## Day to day

```bash
# deploy whatever is on main, right now
/srv/genie-attendance-staging/deploy/deploy.sh

# what is it doing
pm2 status
pm2 logs genie-attendance-staging --lines 100

# OTPs — SMS_PROVIDER=console, so codes are printed, not sent
pm2 logs genie-attendance-staging | grep -i otp

# is it up
curl -I https://attendance.staging.genie.genierealty.co/api/health
```

### Going back

`deploy.sh` prints the commit it moved away from, and fails rather than
reporting success if the new build does not answer:

```bash
cd /srv/genie-attendance-staging
git reset --hard <previous-sha>
./deploy/deploy.sh
```

---

## Things worth knowing

**PM2 runs one process in fork mode, not cluster.** Socket.IO holds
connections; cluster mode would spread a client's polling requests over
workers that share no state, and the live feed would drop for no visible
reason.

**`deploy.sh` resets but never cleans.** `backend/.env`, `backend/uploads`
and `frontend/dist` are untracked and exist only on the server. A
`git clean` would delete the secrets and every attendance photo on the box.

**Caddy was already here.** The bootstrap adds one `import` line to
`/etc/caddy/Caddyfile` — after backing it up — and validates the whole config
before reloading. If validation fails nothing is reloaded and the other sites
carry on untouched.

**Staging data is still personal data.** Attendance selfies, workplace photos
and payroll figures look real enough to matter. The site is served with
`X-Robots-Tag: noindex`, but that is the only thing standing between it and a
search engine — treat the URL as unlisted, not private.
