# Production deployment cheat sheet

Options
- Render: use `render.yaml` (already configured for API + worker). Set `DATABASE_URL`, `ALERT_WEBHOOK_URL` (optional) in dashboard. Health check is `/health`.
- VPS: use Docker or systemd units below. Point DNS `api.guiep.org` to the host/LoadBalancer and terminate TLS (Caddy/NGINX or your cloud LB).

Env vars (minimum)
- `DATABASE_URL` (Postgres 15+ with PostGIS, sslmode=require if managed)
- `API_PORT` (default 8000)
- `WORKER_POLL_INTERVAL_SECONDS` (default 60)
- `WORKER_LOOKBACK_HOURS` (default 48)
- `ALERT_MAG_THRESHOLD` (default 5.5)
- `ALERT_WEBHOOK_URL` (optional)

Render steps
1) Create a Postgres (with PostGIS) database; set `DATABASE_URL` in Render env.
2) Add Web Service from repo using `api/Dockerfile`; health path `/health`.
3) Add Worker from repo using `Dockerfile.worker`; set env vars.
4) Deploy; add DNS CNAME `api.guiep.org -> <render-hostname>`.

Systemd (VPS) steps
1) Copy repo to `/opt/guiep`, `pip install -r requirements.txt && pip install -r api/requirements.txt` (or use Docker).
2) Put env into `/etc/guiep.env` (same keys as above).
3) Copy `deploy/systemd-api.service` and `deploy/systemd-worker.service` to `/etc/systemd/system/`.
4) `sudo systemctl daemon-reload && sudo systemctl enable --now guiep-api guiep-worker`.
5) Terminate TLS in front (Caddy/NGINX) and proxy `api.guiep.org` to `127.0.0.1:8000`.

Health
- API: `GET /health` returns `{"status":"ok"}`.
- Worker: relies on systemd restart; DB wait handled via `scripts/wait_for_db.sh` in container mode.
