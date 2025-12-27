#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE="docker compose -f \"$REPO_ROOT/docker-compose.yml\""

usage() {
  cat <<'EOF'
Usage: scripts/manage.sh [command]
Commands:
  start           Start all services (detached)
  stop            Stop all services
  restart         Restart all services
  status          Show docker compose status
  logs [svc]      Tail logs (svc: api|worker|db; default all)
  health          Hit API health endpoint
  sample          Fetch a sample GeoJSON query (minmag=5)
  stop-worker     Stop only the worker (reduce load)
  start-worker    Start only the worker
EOF
}

run_compose() { bash -lc "$COMPOSE $*"; }

case "${1:-}" in
  start)          run_compose up -d ;;
  stop)           run_compose down ;;
  restart)        run_compose down && run_compose up -d ;;
  status)         run_compose ps ;;
  logs)
    svc="${2:-}"
    if [ -n "$svc" ]; then run_compose logs "$svc" --tail 50
    else run_compose logs --tail 50
    fi
    ;;
  health)         curl -s http://localhost:8000/health ;;
  sample)         curl -s "http://localhost:8000/v1/earthquakes?minmag=5&format=geojson&limit=5" ;;
  stop-worker)    run_compose stop worker ;;
  start-worker)   run_compose start worker ;;
  *)              usage ;;
esac
