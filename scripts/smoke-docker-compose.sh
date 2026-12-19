#!/usr/bin/env bash
set -euo pipefail

# Smoke check for the Docker Compose stack:
#   - https://127.0.0.1:9297/__admin/health
#   - http://127.0.0.1:3000/api/health
#   - http://127.0.0.1:3000/
#
# Usage:
#   bash scripts/smoke-docker-compose.sh [--no-up] [--teardown]

EMULATOR_HEALTH_URL="https://127.0.0.1:9297/__admin/health"
CONSOLE_HEALTH_URL="http://127.0.0.1:3000/api/health"
CONSOLE_UI_URL="http://127.0.0.1:3000/"
MAX_ATTEMPTS="${SMOKE_MAX_ATTEMPTS:-30}"
SLEEP_SECONDS="${SMOKE_SLEEP_SECONDS:-2}"

if ! [[ "$MAX_ATTEMPTS" =~ ^[0-9]+$ ]]; then
  echo "ERROR: SMOKE_MAX_ATTEMPTS must be a non-negative integer (got '$MAX_ATTEMPTS')." >&2
  exit 2
fi
if ! [[ "$SLEEP_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "ERROR: SMOKE_SLEEP_SECONDS must be a non-negative integer (got '$SLEEP_SECONDS')." >&2
  exit 2
fi

NO_UP=0
TEARDOWN=0
STARTED_STACK=0

for arg in "$@"; do
  case "$arg" in
    --no-up)
      NO_UP=1
      ;;
    --teardown)
      TEARDOWN=1
      ;;
    -h|--help)
      sed -n '3,11p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

cleanup() {
  if [[ "$TEARDOWN" -eq 1 && "$STARTED_STACK" -eq 1 ]]; then
    echo "Tearing down docker compose stack..."
    docker compose down
  fi
}
trap cleanup EXIT

if ! command -v curl >/dev/null 2>&1; then
  echo "ERROR: curl is required for the smoke check." >&2
  exit 1
fi

if [[ "$NO_UP" -eq 0 ]]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: docker CLI is not installed or not on PATH." >&2
    exit 1
  fi
  echo "Starting docker compose stack..."
  docker compose up -d
  STARTED_STACK=1
fi

wait_for_url() {
  local label="$1"
  local url="$2"
  local extra_flag="${3:-}"
  local attempt=1

  while [[ "$attempt" -le "$MAX_ATTEMPTS" ]]; do
    if [[ -n "$extra_flag" ]]; then
      if curl "$extra_flag" -fsS --max-time 3 "$url" >/dev/null 2>&1; then
        echo "OK: $label ($url)"
        return 0
      fi
    else
      if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then
        echo "OK: $label ($url)"
        return 0
      fi
    fi
    sleep "$SLEEP_SECONDS"
    attempt=$((attempt + 1))
  done

  echo "FAIL: $label did not become healthy at $url after $((MAX_ATTEMPTS * SLEEP_SECONDS))s" >&2
  return 1
}

wait_for_url "aws-emulator health" "$EMULATOR_HEALTH_URL" "-k"
wait_for_url "emulator-console API health" "$CONSOLE_HEALTH_URL"
wait_for_url "emulator-console UI" "$CONSOLE_UI_URL"

echo "Docker Compose smoke check passed."
