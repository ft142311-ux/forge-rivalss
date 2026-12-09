#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DATA_DIR="${FORGE_RIVALS_EMULATOR_DATA_DIR:-$ROOT/.firebase-codespaces-data}"
LOG_DIR="$ROOT/.codespaces-logs"
mkdir -p "$DATA_DIR" "$LOG_DIR"

export NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true
export GCLOUD_PROJECT=demo-forge-rivals
export GCP_PROJECT=demo-forge-rivals
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099

if ! command -v firebase >/dev/null 2>&1; then
  echo "Firebase CLI is missing. Rebuild the Codespace after postCreateCommand completes." >&2
  exit 1
fi

if ! pgrep -f 'firebase emulators:start.*demo-forge-rivals' >/dev/null 2>&1; then
  EMULATOR_ARGS=(emulators:start --only auth,firestore,functions --project demo-forge-rivals --export-on-exit="$DATA_DIR")
  if [[ -f "$DATA_DIR/firebase-export-metadata.json" ]]; then
    EMULATOR_ARGS+=(--import="$DATA_DIR")
    echo "Restoring saved Firebase Emulator data from $DATA_DIR"
  else
    echo "No emulator export found in $DATA_DIR. Starting an EMPTY isolated emulator."
    echo "Do not run reset/seed scripts. Restore the approved CLEAN_S1_V1 export before gameplay testing."
  fi

  nohup npx firebase "${EMULATOR_ARGS[@]}" >"$LOG_DIR/firebase-emulators.log" 2>&1 &
  echo $! > "$LOG_DIR/firebase-emulators.pid"
fi

if ! pgrep -f 'next dev.*9002' >/dev/null 2>&1; then
  nohup npm run dev:codespace >"$LOG_DIR/next-dev.log" 2>&1 &
  echo $! > "$LOG_DIR/next-dev.pid"
fi

echo "Forge-Rivals Codespace services are starting."
echo "Game: http://localhost:9002 (forwarded privately by Codespaces)"
echo "Firebase Emulator UI: http://localhost:4000"
echo "Logs: $LOG_DIR"
