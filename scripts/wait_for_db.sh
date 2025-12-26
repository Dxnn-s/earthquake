#!/usr/bin/env bash
set -euo pipefail

retries="${1:-20}"
sleep_seconds="${2:-3}"

if [ "${WORKER_NO_DB:-}" = "1" ] || [ "${WORKER_NO_DB:-}" = "true" ] || [ "${WORKER_NO_DB:-}" = "yes" ]; then
  echo "WORKER_NO_DB set; skipping database wait." >&2
  exit 0
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL is not set; cannot wait for database." >&2
  exit 1
fi

attempt=1
while [ "$attempt" -le "$retries" ]; do
  if python - <<'PY' 2>/dev/null; then
import os

import psycopg2

dsn = os.environ["DATABASE_URL"]
conn = psycopg2.connect(dsn)
conn.close()
PY
    exit 0
  fi
  echo "[$attempt/$retries] Waiting for database..." >&2
  attempt=$((attempt + 1))
  sleep "$sleep_seconds"
done

echo "Database did not become ready in time." >&2
exit 1
