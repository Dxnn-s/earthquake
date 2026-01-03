Earthquake Demo Script (Plain English)
======================================

Purpose
-------
Simple walkthrough to explain what the project does, where it runs, and the main features—no deep tech.

What it does
------------
- Pulls the latest earthquake reports from the USGS and keeps a clean, deduped list of events.
- Shows those events in a web page with filters, charts, and quick one-click views.
- Lets you grab the same data through a simple API for other tools or apps.

Where it runs
-------------
- The website is a static page you can open anywhere; it talks to the hosted API (Vercel) or a local one if you’re on your laptop.
- The data is stored in a cloud database (Supabase/Postgres). A small background worker refreshes it every minute.
- There’s also a basic Streamlit viewer and an iframe-friendly embed if you want to drop the chart into another site.

Features to show (3–5 minutes)
------------------------------
- Filters: adjust minimum magnitude, pick a region, and flip between magnitude or depth charts.
- Quick Queries: one-click presets (e.g., last 24h, M≥5) that load a chart and table; export to CSV or Excel; open the live API URL.
- Alerts: turn on alerts, set a threshold, and view recent alerts (kept locally and can also pull from the database).
- Dev Tools panel (optional): unlock with a simple passcode, pick which API to hit, run sample queries, and see the raw results.

Fallback story
--------------
- If the hosted API is ever down, the page quietly switches to the public USGS feed so you still see fresh data (the status text notes the source).

One-liner to read
-----------------
“This pulls the latest USGS earthquakes, keeps a clean master list in the cloud, and serves it through a simple API and a lightweight website. You can filter, run one-click presets, export the results, turn on alerts, and even embed the chart elsewhere. If the API ever hiccups, it automatically falls back to the public feed so you still see updates.” 
