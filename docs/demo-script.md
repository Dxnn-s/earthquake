Earthquake Demo Script
======================

Purpose
-------
Quick, plain-English walkthrough you can read aloud to showcase the project. Covers data flow, what to click, and backup talking points.

Pre-call sanity checks
----------------------
- Make sure `DATABASE_URL` is set for the API you’ll demo (local FastAPI or Vercel). Hit `...?limit=5&format=geojson` to confirm it responds.
- Optional: run `python -m pipeline.ingest_usgs --hours 48` once so you have fresh data.
- If showing alerts backed by the DB, ensure the alerts endpoint is up; otherwise stick to the local history view.

What this app is
----------------
- Static frontend `index.html` that auto-targets your API (Vercel `/api/earthquakes` or local `http://localhost:8000/v1/earthquakes`) and falls back to the USGS CSV if the API is down.
- Same JS powers an iframe-friendly embed (`embed/index.html`) and a Streamlit viewer (`magnitude.py`) that uses the API.
- Data pipeline: USGS feed → `pipeline/ingest_usgs.py` dedupes with 5s/15km strict and 60s/25km +0.3 mag relaxed → PostGIS schema `db/schema.sql` → served by FastAPI (`api/main.py`) and Vercel (`api/earthquakes.js`). Worker (`worker/main.py`, `Dockerfile.worker`, `render.yaml`) polls every 60s; one-shot ingest is `python -m pipeline.ingest_usgs --hours 48`.

Filters the API supports (both FastAPI and Vercel)
--------------------------------------------------
- `start`, `end` (ISO UTC)
- `minmag`, `maxmag`
- `lat`, `lon`, `radius_km`
- `bbox` (minlon,minlat,maxlon,maxlat)
- `limit` (caps at 2000), `format=geojson` for a FeatureCollection

Live demo flow (3–5 minutes)
----------------------------
- Open `index.html`: move the Minimum Magnitude slider; switch Magnitude/Depth radio; pick a Region.
- Run a Quick Query preset (e.g., “Last 24 Hours” or “M≥5”): point out chart + paged table, click “Open API URL,” and export CSV/XLSX.
- Toggle Alerts: check “Enable Alerts,” set a threshold, click “Refresh from DB.” Mention that alerts persist in local history and can pull from the API if available.
- Open Dev Tools (passcode `passcode`): switch endpoint (auto/Vercel/local), run “Basic” and “GeoJSON” tests, show inline JSON + mini chart; note the status dot for connectivity.

Backup talking points (if time or questions)
--------------------------------------------
- Fallback behavior: if the API is unreachable, the page silently loads the USGS day CSV so charts still populate (status text shows the source).
- Embeds: `embed/index.html` hides controls; accepts URL params like `?minMag=4&chart=depth`.
- Streamlit: `magnitude.py` uses the same API with sidebar filters and simple Mag/Depth plots.
- Ops: `docker compose up --build` for local PostGIS + FastAPI + worker; `render.yaml` and `Dockerfile.worker` for hosted 60s polling; GitHub Actions workflow exists for a 5-minute cadence.

One-liner narrative you can reuse
---------------------------------
“We ingest the USGS feed, dedupe it into canonical V1 events in PostGIS, and serve it through both FastAPI and a Vercel function. The static frontend auto-detects the API, falls back to the USGS CSV if needed, gives one-click presets with charts/tables/exports, a small alerts prototype, and a passworded dev panel to probe the API without writing code.” 
