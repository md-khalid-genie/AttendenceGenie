#!/usr/bin/env bash
#
# One-time setup of the Genie Attendance STAGING server.
#
# Safe to run again: every step checks before it acts, so re-running after a
# failure (or after filling in the secrets it asks for) picks up where it left
# off rather than starting over.
#
# This box already serves other sites through Caddy. Nothing here touches them:
# the Caddy config is added as its own file under /etc/caddy/sites, the main
# Caddyfile is backed up before the single `import` line is appended, and the
# result is validated before Caddy is asked to reload.
#
#   sudo bash deploy/bootstrap-staging.sh
#
set -euo pipefail

APP_NAME="genie-attendance-staging"
APP_DIR="/srv/${APP_NAME}"
REPO="https://github.com/md-khalid-genie/AttendenceGenie.git"
BRANCH="main"
DOMAIN="attendance.staging.genie.genierealty.co"
PORT="5050"
NODE_MAJOR="24"          # Matches the development machine. Mismatched majors
                         # surface as runtime errors nobody can reproduce.

CADDYFILE="/etc/caddy/Caddyfile"
SITE_DIR="/etc/caddy/sites"
SITE_FILE="${SITE_DIR}/${DOMAIN}.caddy"
ENV_FILE="${APP_DIR}/backend/.env"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
info() { printf '  \033[34m·\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run this as root: sudo bash deploy/bootstrap-staging.sh"

bold "Genie Attendance — staging bootstrap"
echo  "  domain ${DOMAIN}  ·  port ${PORT}  ·  ${APP_DIR}"
echo

# ── 1. System packages ───────────────────────────────────────────────
bold "1. System packages"
export DEBIAN_FRONTEND=noninteractive
missing=()
for p in git curl ca-certificates openssl; do
  dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p")
done
if [ ${#missing[@]} -gt 0 ]; then
  info "installing: ${missing[*]}"
  apt-get update -qq
  apt-get install -y -qq "${missing[@]}"
fi
ok "git, curl, openssl present"

# ── 2. Node ──────────────────────────────────────────────────────────
bold "2. Node.js ${NODE_MAJOR}.x"
current_major="$(node -v 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/' || echo none)"
if [ "$current_major" != "$NODE_MAJOR" ]; then
  info "found '${current_major}', installing ${NODE_MAJOR}.x from NodeSource"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null
  apt-get install -y -qq nodejs
fi
ok "node $(node -v), npm $(npm -v)"

# ── 3. PM2 ───────────────────────────────────────────────────────────
bold "3. PM2"
if ! command -v pm2 >/dev/null 2>&1; then
  info "installing pm2 globally"
  npm install -g pm2 >/dev/null
fi
# Resurrect the saved process list after a reboot. Idempotent.
pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true
ok "pm2 $(pm2 -v)"

# ── 4. Source ────────────────────────────────────────────────────────
bold "4. Source checkout"
if [ ! -d "${APP_DIR}/.git" ]; then
  info "cloning ${REPO}"
  mkdir -p "$(dirname "$APP_DIR")"
  git clone --branch "$BRANCH" --single-branch "$REPO" "$APP_DIR" >/dev/null 2>&1
else
  info "already cloned, fetching"
  git -C "$APP_DIR" remote set-url origin "$REPO"
  git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
  # Never `git clean` here: backend/.env is untracked and must survive.
  git -C "$APP_DIR" reset --hard "origin/${BRANCH}" >/dev/null
fi
chmod +x "${APP_DIR}"/deploy/*.sh
ok "at $(git -C "$APP_DIR" rev-parse --short HEAD) on ${BRANCH}"

# ── 5. Environment ───────────────────────────────────────────────────
bold "5. Environment"
if [ ! -f "$ENV_FILE" ]; then
  info "creating ${ENV_FILE} with freshly generated secrets"
  # Three DIFFERENT long random values, as the application demands in
  # production — it refuses to boot on a guessable or shared secret.
  jwt="$(openssl rand -hex 48)"
  vjwt="$(openssl rand -hex 48)"
  qjwt="$(openssl rand -hex 48)"
  seedpw="$(openssl rand -base64 18 | tr -d '/+=' )Aa1!"

  sed \
    -e "s|__JWT_SECRET__|${jwt}|" \
    -e "s|__VERIFICATION_JWT_SECRET__|${vjwt}|" \
    -e "s|__QR_JWT_SECRET__|${qjwt}|" \
    -e "s|__SEED_ADMIN_PASSWORD__|${seedpw}|" \
    -e "s|__DOMAIN__|${DOMAIN}|g" \
    -e "s|__PORT__|${PORT}|" \
    "${APP_DIR}/deploy/staging.env.template" > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  ok "secrets generated"
  warn "the seeded admin password was written to ${ENV_FILE} — read it there, change it after first sign-in"
else
  ok "${ENV_FILE} already exists, left untouched"
fi

if grep -q "__FILL_ME__" "$ENV_FILE"; then
  echo
  warn "This staging server has no database yet."
  echo
  echo "  Fill these in and run this script again:"
  echo
  grep -n "__FILL_ME__" "$ENV_FILE" | sed 's/^/    /'
  echo
  echo "    nano ${ENV_FILE}"
  echo
  echo "  Supabase project → Settings → API gives the URL and both keys."
  echo "  The service_role key is a full-access credential: it belongs only in"
  echo "  this file, never in the repository or the frontend."
  echo
  die "Stopped before starting the app, so it cannot crash-loop on a missing database."
fi
ok "database settings present"

# ── 6. Build ─────────────────────────────────────────────────────────
bold "6. Install and build"
info "backend dependencies (production only)"
npm --prefix "${APP_DIR}/backend" ci --omit=dev --no-audit --no-fund >/dev/null
info "frontend dependencies (build needs the dev ones)"
npm --prefix "${APP_DIR}/frontend" ci --no-audit --no-fund >/dev/null
info "building the SPA"
npm --prefix "${APP_DIR}/frontend" run build >/dev/null
ok "frontend/dist built — the API process serves it, so one origin serves both"

# ── 7. Process ───────────────────────────────────────────────────────
bold "7. Process manager"
cd "$APP_DIR"
if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  pm2 reload "$APP_NAME" --update-env >/dev/null
  ok "reloaded ${APP_NAME}"
else
  pm2 start "${APP_DIR}/deploy/ecosystem.config.cjs" >/dev/null
  ok "started ${APP_NAME}"
fi
pm2 save >/dev/null
ok "process list saved, survives reboot"

# ── 8. Caddy ─────────────────────────────────────────────────────────
bold "8. Caddy"
if ! command -v caddy >/dev/null 2>&1; then
  die "Caddy is not installed, but this box was serving through it. Investigate before continuing."
fi

mkdir -p "$SITE_DIR"
sed -e "s|__DOMAIN__|${DOMAIN}|g" -e "s|__PORT__|${PORT}|g" \
  "${APP_DIR}/deploy/site.caddy.template" > "$SITE_FILE"
ok "wrote ${SITE_FILE}"

if ! grep -qE "^\s*import\s+${SITE_DIR}/\*" "$CADDYFILE"; then
  backup="${CADDYFILE}.bak.$(date +%Y%m%d%H%M%S)"
  cp "$CADDYFILE" "$backup"
  info "backed up the existing Caddyfile to ${backup}"
  # Appended, never prepended: a global options block must stay the first
  # thing in the file, and prepending an import would displace it.
  printf '\n# Added by genie-attendance staging bootstrap\nimport %s/*.caddy\n' "$SITE_DIR" >> "$CADDYFILE"
  ok "added the import line"
else
  ok "import line already present"
fi

if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
  echo
  caddy validate --config "$CADDYFILE" --adapter caddyfile || true
  die "Caddy rejected the config. The other sites on this box are still running on the old one — nothing was reloaded."
fi
ok "config validates"

systemctl reload caddy
ok "Caddy reloaded — other sites on this box were never interrupted"

# ── 9. Verify ────────────────────────────────────────────────────────
bold "9. Verify"
sleep 3
local_health="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1:${PORT}/api/health" || echo 000)"
if [ "$local_health" = "200" ]; then
  ok "the app answers on 127.0.0.1:${PORT}"
else
  warn "local health check returned ${local_health} — see: pm2 logs ${APP_NAME} --lines 50"
fi

# Caddy fetches a certificate on the first request for a new host, which can
# take a few seconds. A non-200 here is usually just that, not a failure.
public_health="$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "https://${DOMAIN}/api/health" || echo 000)"
if [ "$public_health" = "200" ]; then
  ok "https://${DOMAIN} is live with a trusted certificate"
else
  warn "https://${DOMAIN} returned ${public_health} — give Let's Encrypt a moment and retry:"
  echo "        curl -I https://${DOMAIN}/api/health"
fi

echo
bold "Staging is up."
echo "  app        https://${DOMAIN}"
echo "  logs       pm2 logs ${APP_NAME}"
echo "  redeploy   ${APP_DIR}/deploy/deploy.sh"
echo
echo "  Next, so pushes deploy themselves — add these to the repository's"
echo "  Settings → Secrets and variables → Actions:"
echo "    STAGING_HOST  $(curl -s --max-time 5 ifconfig.me || echo '<this server IP>')"
echo "    STAGING_USER  root"
echo "    STAGING_SSH_KEY   the PRIVATE half of the deploy key"
echo
