#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
EXPECTED_BRANCH="feature/beta-fresh-season-one"
CURRENT_BRANCH="$(git branch --show-current)"
if [[ "$CURRENT_BRANCH" != "$EXPECTED_BRANCH" ]]; then
  echo "Refusing deployment: expected branch $EXPECTED_BRANCH, got $CURRENT_BRANCH." >&2
  exit 1
fi
if [[ ! -f .env.oracle ]]; then
  echo "Missing .env.oracle. Copy .env.oracle.example and fill it with isolated Beta settings." >&2
  exit 1
fi
if [[ ! -s .secrets/firebase-admin.json ]]; then
  echo "Missing .secrets/firebase-admin.json. Add the service account JSON for forge-rivals-beta only." >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Run sudo bash scripts/oracle-bootstrap.sh first." >&2
  exit 1
fi
set -a
source .env.oracle
set +a
if [[ "\${NEXT_PUBLIC_FIREBASE_PROJECT_ID:-}" != "forge-rivals-beta" || "\${GCLOUD_PROJECT:-}" != "forge-rivals-beta" ]]; then
  echo "Refusing deployment: only the isolated forge-rivals-beta Firebase project is permitted." >&2
  exit 1
fi
if [[ -z "\${DOMAIN:-}" || "$DOMAIN" == "game.example.com" ]]; then
  echo "Set DOMAIN to a real DNS name pointing to this VM." >&2
  exit 1
fi
if [[ -z "\${CRON_SECRET:-}" || \${#CRON_SECRET} -lt 32 || "$CRON_SECRET" == "replace-with-a-long-random-secret" ]]; then
  echo "Set a unique CRON_SECRET with at least 32 characters." >&2
  exit 1
fi
node -e "const fs=require('fs');const a=JSON.parse(fs.readFileSync('.secrets/firebase-admin.json','utf8'));if(a.project_id!=='forge-rivals-beta')process.exit(2)" || {
  echo "Firebase Admin credential must belong to forge-rivals-beta. Refusing deployment." >&2
  exit 1
}
docker compose --env-file .env.oracle -f docker-compose.oracle.yml up -d --build
docker compose --env-file .env.oracle -f docker-compose.oracle.yml ps
