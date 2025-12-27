# Local Operations Cheat Sheet

Run everything from WSL in the repo root:
```
cd "/mnt/c/Users/Dennis Xu/OneDrive - Fulton County Schools/High School/ECs/Projects/earthquake"
```

If Docker isn’t on your WSL PATH, add the Docker Desktop CLI for the session:
```
export PATH=/mnt/wsl/docker-desktop/cli-tools/usr/bin:$PATH
docker --version
docker compose version
```

## Start / Stop
- Start all services: `docker compose up -d`
- Stop all services (frees CPU/RAM): `docker compose down`
- Pause worker only (keep API/DB up): `docker compose stop worker` (resume with `docker compose start worker`)

## Status / Logs
- Status: `docker compose ps`
- API logs: `docker compose logs api --tail 50`
- Worker logs: `docker compose logs worker --tail 50`
- DB logs: `docker compose logs db --tail 20`

## Health / Queries
- API health: `curl http://localhost:8000/health`
- Sample data: `curl "http://localhost:8000/v1/earthquakes?minmag=5&format=geojson&limit=5"`
- Nearby search: `curl "http://localhost:8000/v1/nearby?lat=35&lon=140&radius_km=500&limit=10"`

## Dashboard
- Open `dashboard.html` in a browser and set API Base to `http://localhost:8000`.

## Common tweaks
- Lower worker load: set `WORKER_POLL_INTERVAL_SECONDS` higher in `.env` (e.g., 300 for 5 minutes), then `docker compose down && docker compose up -d`.
- Silence compose warning: remove the `version:` line from `docker-compose.yml` (optional).
