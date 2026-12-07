#!/usr/bin/env bash
#
# Deploy the current main branch to staging. Run on the server, by hand or by
# the GitHub Actions workflow.
#
# Deliberately small: bootstrap-staging.sh owns everything that only needs
# doing once (Node, PM2, Caddy, secrets). This script is the part that repeats,
# so it stays fast and has little to go wrong.
#
set -euo pipefail

APP_NAME="genie-attendance-staging"
APP_DIR="/srv/${APP_NAME}"
BRANCH="main"
PORT="5050"
DOMAIN="attendance.staging.genie.genierealty.co"

ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
info() { printf '  \033[34m·\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

cd "$APP_DIR" || die "${APP_DIR} is missing. Run deploy/bootstrap-staging.sh first."
[ -f backend/.env ] || die "backend/.env is missing. Run deploy/bootstrap-staging.sh first."

printf '\033[1mDeploying %s\033[0m\n' "$APP_NAME"
previous="$(git rev-parse --short HEAD)"

# ── Source ───────────────────────────────────────────────────────────
git fetch --quiet origin "$BRANCH"
target="$(git rev-parse --short "origin/${BRANCH}")"
if [ "$previous" = "$target" ]; then
  info "already at ${target}, redeploying anyway to pick up dependency changes"
fi
# reset, never clean: backend/.env and frontend/dist are untracked and
# deliberately live only on this machine.
git reset --hard "origin/${BRANCH}" >/dev/null
chmod +x deploy/*.sh
ok "${previous} → ${target}"

# ── Dependencies ─────────────────────────────────────────────────────
# `npm ci` is used rather than `npm install` so the lockfile decides, and a
# deploy can never quietly resolve a different dependency tree than the one
# that was tested.
info "backend dependencies"
npm --prefix backend ci --omit=dev --no-audit --no-fund >/dev/null
info "frontend dependencies"
npm --prefix frontend ci --no-audit --no-fund >/dev/null

# ── Build ────────────────────────────────────────────────────────────
info "building the SPA"
npm --prefix frontend run build >/dev/null
[ -f frontend/dist/index.html ] || die "The build produced no frontend/dist/index.html. Nothing was restarted, so the running version is untouched."
ok "built"

# ── Restart ──────────────────────────────────────────────────────────
# `reload` rather than `restart`: PM2 brings the replacement up before taking
# the old process down, so an employee mid clock-in does not get a dead socket.
pm2 reload "$APP_NAME" --update-env >/dev/null 2>&1 || pm2 start deploy/ecosystem.config.cjs >/dev/null
pm2 save >/dev/null
ok "process reloaded"

# ── Health ───────────────────────────────────────────────────────────
# Give it a moment to bind, then insist it actually answers. A deploy that
# leaves the app dead should fail loudly, not report success.
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT}/api/health" || echo 000)"
  [ "$code" = "200" ] && break
  sleep 2
done

if [ "$code" != "200" ]; then
  printf '\n\033[31m✗ health check failed (%s)\033[0m\n' "$code" >&2
  echo "  The previous version is gone and this one is not answering." >&2
  echo "  Recent logs:" >&2
  pm2 logs "$APP_NAME" --lines 40 --nostream 2>&1 | sed 's/^/    /' >&2
  echo >&2
  echo "  To go back:  cd ${APP_DIR} && git reset --hard ${previous} && ./deploy/deploy.sh" >&2
  exit 1
fi
ok "health check passed"

echo
printf '\033[1mDeployed %s → https://%s\033[0m\n' "$target" "$DOMAIN"
