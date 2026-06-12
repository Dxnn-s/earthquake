GUIEP Earthquake Database scaffold
=================================

What's here
-----------
- `pipeline/ingest_usgs.py`: pulls USGS events for a lookback window (default 48h), dedupes into V1 with the agreed tolerances (5s/15km strict, 60s/25km + 0.3 mag relaxed), writes CSVs, and can upsert into Postgres/PostGIS (Supabase-compatible) when `DATABASE_URL` is set.
- `db/schema.sql`: Postgres/PostGIS DDL for V0/V1 tables and alert bookkeeping.
- `api/earthquakes.js`: Vercel serverless endpoint that queries V1 in Supabase and returns JSON or GeoJSON.
- `magnitude.py`: Streamlit viewer now reads from the Vercel API (Supabase-backed) instead of the public USGS CSV.
- `docker-compose.yml`: local stack with Postgres 15 + PostGIS, FastAPI, and the USGS worker.
- `api/main.py`: FastAPI service that serves V1 data as JSON, GeoJSON, or CSV (UTC timestamps).
- `worker/main.py`: Python loop that re-pulls the last 48h from USGS every 60s and upserts into PostGIS.
- `scripts/wait_for_db.sh`: helper used by the containers to pause until Postgres is ready.

Local dev via Docker
--------------------
1) `cp .env.example .env` (adjust passwords if needed). Defaults are UTC and WGS84 (EPSG:4326).
2) `docker compose up --build`
   - `db`: Postgres 15 + PostGIS, seeded by `db/schema.sql`.
   - `api`: FastAPI at http://localhost:8000/v1/earthquakes?format=geojson
   - `worker`: polls USGS every 60s with a 48h lookback and writes UTC `time_utc` into the DB.
3) Stop the stack with `docker compose down`. Data lives in the `db_data` volume; CSVs land in `./data/`.

Minimal path (least work for you)
---------------------------------
1) Supabase DB (one-time):
   - Create a project, go to Extensions -> enable PostGIS.
   - SQL editor -> run the contents of `db/schema.sql`.
   - Copy the `postgres://...` connection string (Service Role works for server side).
2) Local env:
   - `cp .env.example .env` and paste your `DATABASE_URL`.
   - `pip install -r requirements.txt`.
3) One command to ingest:
   - `python -m pipeline.ingest_usgs --hours 48`
     - Writes CSVs to `data/` and upserts into your Supabase DB.
   - Use `--no-db` if you only want CSVs.
4) Scheduler (when you're ready for real-time):
   - Deploy this repo somewhere (Render/Fly/Railway/GitHub Codespaces runner) and run the same command every minute, or keep it as a long-lived worker container. I can add a minimal `docker-compose.yml` if you want.

Using the Supabase DB from Vercel
---------------------------------
- Set `DATABASE_URL` in Vercel project settings (use the Supabase *pooled* connection string with `sslmode=require`).
- Keep SSL verification enabled by default. If Vercel reports `SELF_SIGNED_CERT_IN_CHAIN` for the Supabase pooler, set `DB_SSL_REJECT_UNAUTHORIZED=false` explicitly in Vercel.
- Deploy; the serverless function at `/api/earthquakes` will query V1 (`earthquake_clusters_v1`).
- Query parameters (all optional):
  - `start`, `end` (ISO timestamps, UTC)
  - `minmag`, `maxmag` (numbers)
  - `lat`, `lon`, `radius_km` (for ST_DWithin geo filter)
  - `bbox=minLon,minLat,maxLon,maxLat` (rectangle via ST_MakeEnvelope)
  - `polygon=lon,lat;lon,lat;…` (3-200 vertices via ST_GeogFromText)
  - `limit` (default 200, max 2000)
  - `format=geojson` to get a FeatureCollection; otherwise returns `{ data, count }`.
- Example: `/api/earthquakes?minmag=5&lat=35&lon=140&radius_km=500&format=geojson`
- Polygon/bbox shape parsing is shared with `/api/subscribe` via `lib/geo.js`.

Quick start (CSV only, no DB)
-----------------------------
1) `pip install -r requirements.txt`
2) `python -m pipeline.ingest_usgs --hours 48 --output-dir data`

Streamlit app against your API
------------------------------
- Set `EARTHQUAKE_API_BASE` (e.g., `https://your-vercel-app.vercel.app`) or let it default to `http://localhost:3000`.
- Run `streamlit run magnitude.py`
- The app calls `/api/earthquakes?format=geojson&limit=2000` with a 48h window and plots magnitude/depth over time using canonical V1 data.

Running the ingester off your computer
--------------------------------------
- Containerized worker (Render/Railway/Fly/etc.): use `Dockerfile.worker`. Set `DATABASE_URL` in the platform env, and run the image. It loops every 60s:
  - `CMD`: `while true; do python -m pipeline.ingest_usgs --hours 48; sleep 60; done`
- Local Docker test:
  - `docker build -f Dockerfile.worker -t guiep-worker .`
  - `docker run --rm -e DATABASE_URL="postgresql://...:6543/postgres?sslmode=require" guiep-worker`
- Cron/Task Scheduler (non-container): run `python -m pipeline.ingest_usgs --hours 48` every minute with `DATABASE_URL` set.
- Render deploy:
  - `render.yaml` defines a worker using `Dockerfile.worker`.
  - In Render dashboard: create a new “Blueprint” deploy pointing to this repo; set env var `DATABASE_URL` to your Supabase pooled URL (`...:6543/...?...sslmode=require`).
  - Deploy. The worker will loop every 60s to keep V0/V1 updated.
- GitHub Actions (free, 5-min cadence):
  - `.github/workflows/ingest.yml` runs `python -m pipeline.ingest_usgs --hours 48` every 5 minutes (GitHub's minimum) or on-demand.
  - In your repo settings -> Secrets -> Actions: add `DATABASE_URL` (pooled Supabase URI).
  - Push to main; Actions will start on the schedule. This keeps data flowing without hosting a worker yourself.

Operational notes
-----------------
- The ingester re-sorts events by time before clustering and prefers the most recently updated source record as canonical within a cluster.
- Re-running the script is idempotent on the unique keys `(src, src_event_id, updated_src)` and `v1_id`.
- PostGIS indexes are created for time and geography; partitions can be added later if needed.

Alert channels
--------------
- Browser alerts can be enabled in the dashboard and use the currently loaded earthquake data plus `/api/alerts` when available.
- Worker webhooks fire once per V1 event/threshold. Set `ALERT_WEBHOOK_URL` to a Discord webhook, Slack incoming webhook, or generic endpoint.
- `ALERT_WEBHOOK_KIND=auto` detects Discord/Slack from the URL; override with `discord`, `slack`, or `generic` if needed.
- Email earthquake alerts use the same SMTP settings as storage alerts. Set `SMTP_USER`, `SMTP_PASS`, and comma-separated `ALERT_EMAIL_TO`.
- SMS alerts use carrier email gateways through SMTP. Set comma-separated `ALERT_SMS_TO` values such as `4045551212@vtext.com`, `4045551212@txt.att.net`, or `4045551212@tmomail.net`.
- For reliable SMS, use Twilio instead of carrier gateways. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, and comma-separated `TWILIO_TO_NUMBERS`.
- Per-subscriber unsubscribe links use `PUBLIC_BASE_URL` (for example, `https://your-app.vercel.app`).

Per-subscriber alerts
---------------------
- The dashboard includes a no-login subscription form backed by `/api/subscribe`, `/api/confirm`, and `/api/unsubscribe`.
- Subscribers can set their own minimum magnitude and a region in one of four modes:
  - **Worldwide** — no spatial filter
  - **Circle** — latitude / longitude / radius_km (legacy, still the default)
  - **Bounding box** — pass `bbox=minLon,minLat,maxLon,maxLat` to `/api/subscribe`
  - **Polygon** — pass `polygon=lon,lat;lon,lat;…` (3-200 vertices) to `/api/subscribe`
- `region_mode` is inferred from the inputs when omitted; sending it explicitly is fine. Bbox and polygon shapes are stored as PostGIS `GEOGRAPHY(POLYGON, 4326)`. The worker matches events against every region mode in a single SQL query (ST_DWithin for circle, ST_Intersects for bbox/polygon).
- Email subscriptions require confirmation. Phone-only subscriptions are active immediately.
- The worker checks confirmed subscriptions after each V1 update and records deliveries in `subscription_alerts_sent` to prevent duplicate messages.
- The scheduled GitHub Actions worker applies `db/migrations/003_alert_subscriptions.sql` and `db/migrations/005_polygon_alerts.sql` before ingesting so the subscription tables stay available.

Natural-language query parser
-----------------------------
- The Query Builder accepts free-form English (e.g. `M5+ in Japan past 7 days, top 200`).
- `/api/parse-query` calls Groq's free Llama tier when `GROQ_API_KEY` is set; otherwise the client silently falls back to a regex parser. Status line shows `Applied · AI:` or `Applied · rules:` so you can tell which path ran.
- The serverless function lives at `lib/parse-query.js` and is mounted under `/api/health` via a `vercel.json` rewrite, keeping the project under the Hobby tier's 12-function cap.

Analysis forecasts
------------------
- `/api/predictions` runs the first baseline model, `baseline_rate_poisson_v1`, against recent V1 events.
- Outputs include expected event count, M3+/M5+/M6+ probabilities, anomaly ratio, risk score, model metadata, and explanations.
- `db/migrations/004_prediction_runs.sql` adds optional prediction-run storage for comparing model versions over time.
- Future Professor Gu equations should plug into the same output contract as a new `model_id`, leaving the dashboard/API shape stable.

What remains manual
-------------------
- Supabase project creation + PostGIS enable + running `db/schema.sql` (cannot be done from here without your credentials).
- Pasting secrets (`DATABASE_URL`, later webhook/map keys) into `.env` or your host.
- Turning on the scheduler/worker in your chosen host.
- Adjusting dedupe tolerances/weights if you want changes (current defaults match the brief).
- Wiring alerts/webhooks/dashboard endpoints (not yet implemented).
