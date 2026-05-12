"""
Lightweight USGS ingester and deduper.

- Pulls 48h (configurable) of USGS events via the FDSN GeoJSON API.
- Produces local CSVs for V0 (raw/normalized) and V1 (deduped canonical).
- If DATABASE_URL is set and psycopg2 can connect, upserts into Postgres/PostGIS
  using a schema compatible with db/schema.sql (works with Supabase).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import uuid
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd
import requests
from dotenv import load_dotenv

try:
    import psycopg2
    import psycopg2.extras
except Exception:  # psycopg2 is optional
    psycopg2 = None  # type: ignore


USGS_FDSN_URL = "https://earthquake.usgs.gov/fdsnws/event/1/query"
SRC = "USGS"

# Dedup tolerances (matches the brief: strict 5s/15km, relaxed 60s/25km + mag delta)
STRICT_TIME_S = 5
STRICT_DIST_KM = 15
RELAXED_TIME_S = 60
RELAXED_DIST_KM = 25
RELAXED_MAG_DIFF = 0.3


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return distance in kilometers between two lat/lon points."""
    from math import asin, cos, radians, sin, sqrt

    R = 6371.0
    dlat = radians(lat2 - lat1)
    dlon = radians(lon2 - lon1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon / 2) ** 2
    return 2 * R * asin(sqrt(a))


def fetch_usgs(start: dt.datetime, end: dt.datetime) -> List[Dict[str, Any]]:
    params = {
        "format": "geojson",
        "starttime": start.strftime("%Y-%m-%dT%H:%M:%S"),
        "endtime": end.strftime("%Y-%m-%dT%H:%M:%S"),
        "orderby": "time-asc",
    }
    resp = requests.get(USGS_FDSN_URL, params=params, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    return data.get("features", [])


def parse_millis_timestamp(value: Optional[float]) -> Optional[dt.datetime]:
    if value is None:
        return None
    try:
        return dt.datetime.fromtimestamp(value / 1000, tz=dt.timezone.utc)
    except Exception:
        return None


def normalize_features(features: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    events: List[Dict[str, Any]] = []
    for feature in features:
        props = feature.get("properties", {}) or {}
        geom = feature.get("geometry", {}) or {}
        coords = geom.get("coordinates") or [None, None, None]
        lon, lat, depth = (coords + [None, None, None])[:3]
        time_utc = parse_millis_timestamp(props.get("time"))
        updated = parse_millis_timestamp(props.get("updated"))
        events.append(
            {
                "src": SRC,
                "src_event_id": feature.get("id"),
                "time_utc": time_utc,
                "updated_src": updated,
                "latitude": lat,
                "longitude": lon,
                "depth_km": depth,
                "mag": props.get("mag"),
                "mag_type": props.get("magType"),
                "place": props.get("place"),
                "status": props.get("status"),
                "tsunami": props.get("tsunami"),
                "sig": props.get("sig"),
                "rms": props.get("rms"),
                "gap": props.get("gap"),
                "nst": props.get("nst"),
                "alert": props.get("alert"),
                "mmi": props.get("mmi"),
                "raw": feature,
            }
        )
    # Drop unusable rows
    events = [e for e in events if e["time_utc"] and e["latitude"] is not None and e["longitude"] is not None]
    # Sort by time to stabilize clustering
    events.sort(key=lambda e: e["time_utc"])
    return events


def match_cluster(event: Dict[str, Any], clusters: List[Dict[str, Any]]) -> Optional[int]:
    for idx, cluster in enumerate(clusters):
        dt_seconds = abs((event["time_utc"] - cluster["time_utc"]).total_seconds())
        dist_km = haversine_km(event["latitude"], event["longitude"], cluster["latitude"], cluster["longitude"])
        mag = event.get("mag")
        cluster_mag = cluster.get("best_mag")
        mag_diff = abs(mag - cluster_mag) if (mag is not None and cluster_mag is not None) else None
        if dt_seconds <= STRICT_TIME_S and dist_km <= STRICT_DIST_KM:
            return idx
        if (
            dt_seconds <= RELAXED_TIME_S
            and dist_km <= RELAXED_DIST_KM
            and (mag_diff is None or mag_diff <= RELAXED_MAG_DIFF)
        ):
            return idx
    return None


def cluster_events(events: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], List[Tuple[int, uuid.UUID]]]:
    clusters: List[Dict[str, Any]] = []
    membership: List[Tuple[int, uuid.UUID]] = []

    for i, ev in enumerate(events):
        match_idx = match_cluster(ev, clusters)
        if match_idx is None:
            v1_id = uuid.uuid4()
            clusters.append(
                {
                    "v1_id": v1_id,
                    "time_utc": ev["time_utc"],
                    "latitude": ev["latitude"],
                    "longitude": ev["longitude"],
                    "best_mag": ev.get("mag"),
                    "best_mag_type": ev.get("mag_type"),
                    "best_depth_km": ev.get("depth_km"),
                    "place": ev.get("place"),
                    "canonical_src": ev["src"],
                    "canonical_src_event_id": ev["src_event_id"],
                    "canonical_updated": ev.get("updated_src"),
                    "sources": [
                        {
                            "src": ev["src"],
                            "src_event_id": ev["src_event_id"],
                            "mag": ev.get("mag"),
                            "mag_type": ev.get("mag_type"),
                            "depth_km": ev.get("depth_km"),
                            "updated_src": ev.get("updated_src").isoformat() if ev.get("updated_src") else None,
                        }
                    ],
                    "first_seen": dt.datetime.now(tz=dt.timezone.utc),
                    "last_updated": ev.get("updated_src") or dt.datetime.now(tz=dt.timezone.utc),
                }
            )
            membership.append((i, v1_id))
            continue

        cluster = clusters[match_idx]
        cluster["sources"].append(
            {
                "src": ev["src"],
                "src_event_id": ev["src_event_id"],
                "mag": ev.get("mag"),
                "mag_type": ev.get("mag_type"),
                "depth_km": ev.get("depth_km"),
                "updated_src": ev.get("updated_src").isoformat() if ev.get("updated_src") else None,
            }
        )
        # Prefer the event with the latest updated_src as canonical
        if not cluster.get("canonical_updated") or (
            ev.get("updated_src") and ev["updated_src"] > cluster["canonical_updated"]
        ):
            cluster.update(
                {
                    "time_utc": ev["time_utc"],
                    "latitude": ev["latitude"],
                    "longitude": ev["longitude"],
                    "best_mag": ev.get("mag"),
                    "best_mag_type": ev.get("mag_type"),
                    "best_depth_km": ev.get("depth_km"),
                    "place": ev.get("place"),
                    "canonical_src": ev["src"],
                    "canonical_src_event_id": ev["src_event_id"],
                    "canonical_updated": ev.get("updated_src"),
                }
            )
        cluster["last_updated"] = max(
            cluster.get("last_updated") or cluster["first_seen"], ev.get("updated_src") or cluster["first_seen"]
        )
        membership.append((i, cluster["v1_id"]))
    return clusters, membership


def ensure_schema(conn) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE EXTENSION IF NOT EXISTS postgis;
            CREATE TABLE IF NOT EXISTS v0_raw (
                id BIGSERIAL PRIMARY KEY,
                src TEXT NOT NULL DEFAULT 'USGS',
                src_event_id TEXT NOT NULL,
                updated_src TIMESTAMPTZ,
                ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                payload JSONB NOT NULL,
                UNIQUE (src, src_event_id, updated_src)
            );
            CREATE TABLE IF NOT EXISTS earthquakes_v0 (
                v0_id BIGINT PRIMARY KEY REFERENCES v0_raw(id) ON DELETE CASCADE,
                src TEXT NOT NULL,
                src_event_id TEXT NOT NULL,
                time_utc TIMESTAMPTZ NOT NULL,
                updated_src TIMESTAMPTZ,
                latitude DOUBLE PRECISION NOT NULL,
                longitude DOUBLE PRECISION NOT NULL,
                depth_km DOUBLE PRECISION,
                mag DOUBLE PRECISION,
                mag_type TEXT,
                place TEXT,
                status TEXT,
                geom GEOGRAPHY(POINT, 4326) NOT NULL,
                tsunami INT,
                sig INT,
                rms DOUBLE PRECISION,
                gap DOUBLE PRECISION,
                nst INT,
                mmi DOUBLE PRECISION,
                alert TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_earthquakes_v0_src_event ON earthquakes_v0(src, src_event_id);
            CREATE INDEX IF NOT EXISTS idx_earthquakes_v0_time ON earthquakes_v0(time_utc);
            CREATE INDEX IF NOT EXISTS idx_earthquakes_v0_updated ON earthquakes_v0(updated_src);
            CREATE INDEX IF NOT EXISTS idx_earthquakes_v0_geom ON earthquakes_v0 USING GIST (geom);
            CREATE TABLE IF NOT EXISTS earthquake_clusters_v1 (
                v1_id UUID PRIMARY KEY,
                time_utc TIMESTAMPTZ NOT NULL,
                latitude DOUBLE PRECISION NOT NULL,
                longitude DOUBLE PRECISION NOT NULL,
                best_depth_km DOUBLE PRECISION,
                best_mag DOUBLE PRECISION,
                best_mag_type TEXT,
                place TEXT,
                canonical_src TEXT,
                canonical_src_event_id TEXT,
                sources JSONB,
                first_seen TIMESTAMPTZ,
                last_updated TIMESTAMPTZ,
                geom GEOGRAPHY(POINT, 4326) NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_earthquake_clusters_v1_time ON earthquake_clusters_v1(time_utc);
            CREATE INDEX IF NOT EXISTS idx_earthquake_clusters_v1_best_mag ON earthquake_clusters_v1(best_mag);
            CREATE INDEX IF NOT EXISTS idx_earthquake_clusters_v1_geom ON earthquake_clusters_v1 USING GIST (geom);
            CREATE TABLE IF NOT EXISTS v1_membership (
                v0_id BIGINT REFERENCES earthquakes_v0(v0_id) ON DELETE CASCADE,
                v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE,
                PRIMARY KEY (v0_id)
            );
            CREATE TABLE IF NOT EXISTS alerts_fired (
                v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE,
                canonical_src_event_id TEXT,
                threshold NUMERIC NOT NULL,
                fired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (v1_id, threshold)
            );
            ALTER TABLE alerts_fired ADD COLUMN IF NOT EXISTS canonical_src_event_id TEXT;
            CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_fired_source
                ON alerts_fired (canonical_src_event_id, threshold)
                WHERE canonical_src_event_id IS NOT NULL;
            """
        )
    conn.commit()


def resolve_existing_cluster_ids(
    cur,
    clusters: List[Dict[str, Any]],
) -> Dict[uuid.UUID, uuid.UUID]:
    """Map freshly computed V1 ids to existing DB V1 ids by source event ids."""
    resolved: Dict[uuid.UUID, uuid.UUID] = {}
    for cl in clusters:
        source_ids = sorted(
            {
                src.get("src_event_id")
                for src in cl.get("sources", [])
                if src.get("src") == SRC and src.get("src_event_id")
            }
        )
        if not source_ids:
            continue
        cur.execute(
            """
            SELECT m.v1_id
            FROM v1_membership m
            JOIN earthquakes_v0 ev ON ev.v0_id = m.v0_id
            WHERE ev.src = %s
              AND ev.src_event_id = ANY(%s)
            ORDER BY ev.updated_src DESC NULLS LAST, ev.time_utc DESC
            LIMIT 1
            """,
            (SRC, source_ids),
        )
        row = cur.fetchone()
        if row is None:
            cur.execute(
                """
                SELECT v1_id
                FROM earthquake_clusters_v1
                WHERE canonical_src = %s
                  AND canonical_src_event_id = ANY(%s)
                ORDER BY last_updated DESC NULLS LAST, time_utc DESC
                LIMIT 1
                """,
                (SRC, source_ids),
            )
            row = cur.fetchone()
        if row is not None:
            resolved[cl["v1_id"]] = row[0]
    return resolved


def upsert_database(
    conn,
    events: List[Dict[str, Any]],
    clusters: List[Dict[str, Any]],
    membership: List[Tuple[int, uuid.UUID]],
) -> None:
    ensure_schema(conn)

    with conn.cursor() as cur:
        id_map: List[Optional[int]] = [None] * len(events)
        for i, ev in enumerate(events):
            try:
                cur.execute(
                    """
                    INSERT INTO v0_raw (src, src_event_id, updated_src, payload)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (src, src_event_id, updated_src)
                    DO UPDATE SET payload = EXCLUDED.payload
                    RETURNING id
                    """,
                    (ev["src"], ev["src_event_id"], ev.get("updated_src"), json.dumps(ev["raw"])),
                )
            except TypeError as exc:
                print("Error inserting into v0_raw for event", ev.get("src_event_id"), file=sys.stderr)
                raise
            raw_id = cur.fetchone()[0]
            id_map[i] = raw_id
            cur.execute(
                """
                INSERT INTO earthquakes_v0
                    (v0_id, src, src_event_id, time_utc, updated_src, latitude, longitude, depth_km, mag, mag_type, place, geom, status, tsunami, sig, rms, gap, nst, mmi, alert)
                VALUES
                    (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (v0_id) DO NOTHING
                """,
                (
                    raw_id,
                    ev["src"],
                    ev["src_event_id"],
                    ev["time_utc"],
                    ev.get("updated_src"),
                    ev["latitude"],
                    ev["longitude"],
                    ev.get("depth_km"),
                    ev.get("mag"),
                    ev.get("mag_type"),
                    ev.get("place"),
                    ev["longitude"],
                    ev["latitude"],
                    ev.get("status"),
                    ev.get("tsunami"),
                    ev.get("sig"),
                    ev.get("rms"),
                    ev.get("gap"),
                    ev.get("nst"),
                    ev.get("mmi"),
                    ev.get("alert"),
                ),
            )

        existing_v1_ids = resolve_existing_cluster_ids(cur, clusters)
        if existing_v1_ids:
            for cl in clusters:
                cl["v1_id"] = existing_v1_ids.get(cl["v1_id"], cl["v1_id"])
            membership = [(ev_idx, existing_v1_ids.get(v1_id, v1_id)) for ev_idx, v1_id in membership]

        for cl in clusters:
            try:
                cur.execute(
                    """
                    INSERT INTO earthquake_clusters_v1
                        (v1_id, time_utc, latitude, longitude, geom, best_mag, best_mag_type, best_depth_km, place, canonical_src, canonical_src_event_id, sources, first_seen, last_updated)
                    VALUES
                        (%s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (v1_id) DO UPDATE SET
                        time_utc = EXCLUDED.time_utc,
                        latitude = EXCLUDED.latitude,
                        longitude = EXCLUDED.longitude,
                        geom = EXCLUDED.geom,
                        best_mag = EXCLUDED.best_mag,
                        best_mag_type = EXCLUDED.best_mag_type,
                        best_depth_km = EXCLUDED.best_depth_km,
                        place = EXCLUDED.place,
                        canonical_src = EXCLUDED.canonical_src,
                        canonical_src_event_id = EXCLUDED.canonical_src_event_id,
                        sources = EXCLUDED.sources,
                        last_updated = EXCLUDED.last_updated
                    """,
                    (
                        str(cl["v1_id"]),
                        cl["time_utc"],
                        cl["latitude"],
                        cl["longitude"],
                        cl["longitude"],
                        cl["latitude"],
                        cl.get("best_mag"),
                        cl.get("best_mag_type"),
                        cl.get("best_depth_km"),
                        cl.get("place"),
                        cl.get("canonical_src"),
                        cl.get("canonical_src_event_id"),
                        json.dumps(cl.get("sources", [])),
                        cl.get("first_seen"),
                        cl.get("last_updated"),
                    ),
                )
            except TypeError as exc:
                print("Error inserting/upserting cluster", cl.get("v1_id"), file=sys.stderr)
                raise

        for ev_idx, v1_id in membership:
            raw_id = id_map[ev_idx]
            if raw_id is None:
                continue
            cur.execute(
                """
                INSERT INTO v1_membership (v0_id, v1_id)
                VALUES (%s, %s)
                ON CONFLICT (v0_id) DO UPDATE SET v1_id = EXCLUDED.v1_id
                """,
                (raw_id, str(v1_id)),
            )

    conn.commit()


def write_csvs(output_dir: str, events: List[Dict[str, Any]], clusters: List[Dict[str, Any]]) -> None:
    os.makedirs(output_dir, exist_ok=True)
    v0_df = pd.DataFrame(
        [
            {
                "src": ev["src"],
                "src_event_id": ev["src_event_id"],
                "time_utc": ev["time_utc"],
                "updated_src": ev.get("updated_src"),
                "latitude": ev["latitude"],
                "longitude": ev["longitude"],
                "depth_km": ev.get("depth_km"),
                "mag": ev.get("mag"),
                "mag_type": ev.get("mag_type"),
                "place": ev.get("place"),
                "status": ev.get("status"),
                "tsunami": ev.get("tsunami"),
                "sig": ev.get("sig"),
                "rms": ev.get("rms"),
                "gap": ev.get("gap"),
                "nst": ev.get("nst"),
                "mmi": ev.get("mmi"),
                "alert": ev.get("alert"),
            }
            for ev in events
        ]
    )
    v1_df = pd.DataFrame(
        [
            {
                "v1_id": cl["v1_id"],
                "time_utc": cl["time_utc"],
                "latitude": cl["latitude"],
                "longitude": cl["longitude"],
                "best_mag": cl.get("best_mag"),
                "best_mag_type": cl.get("best_mag_type"),
                "best_depth_km": cl.get("best_depth_km"),
                "place": cl.get("place"),
                "canonical_src": cl.get("canonical_src"),
                "canonical_src_event_id": cl.get("canonical_src_event_id"),
                "sources": json.dumps(cl.get("sources", [])),
                "first_seen": cl.get("first_seen"),
                "last_updated": cl.get("last_updated"),
            }
            for cl in clusters
        ]
    )
    v0_path = os.path.join(output_dir, "v0_usgs.csv")
    v1_path = os.path.join(output_dir, "v1_usgs.csv")
    v0_df.to_csv(v0_path, index=False)
    v1_df.to_csv(v1_path, index=False)
    print(f"Wrote {len(v0_df)} V0 rows to {v0_path}")
    print(f"Wrote {len(v1_df)} V1 rows to {v1_path}")


def run(hours: int, output_dir: str, no_db: bool) -> None:
    end = dt.datetime.now(tz=dt.timezone.utc)
    start = end - dt.timedelta(hours=hours)
    print(f"Fetching USGS events {start.isoformat()} -> {end.isoformat()}")
    features = fetch_usgs(start, end)
    events = normalize_features(features)
    clusters, membership = cluster_events(events)
    write_csvs(output_dir, events, clusters)

    db_url = os.getenv("DATABASE_URL")
    if no_db or not db_url:
        if not db_url:
            print("DATABASE_URL not set; skipping database upsert.")
        else:
            print("no-db flag set; skipping database upsert.")
        return

    if psycopg2 is None:
        print("psycopg2 not installed; cannot write to database.")
        return

    print("Connecting to database to upsert V0/V1...")
    conn = psycopg2.connect(db_url)
    try:
        upsert_database(conn, events, clusters, membership)
        print(f"Upserted {len(events)} V0 rows and {len(clusters)} V1 rows into the database.")
    finally:
        conn.close()


def main() -> None:
    # Load local env file if present for convenience
    load_dotenv()
    parser = argparse.ArgumentParser(description="USGS -> V0/V1 ingester")
    parser.add_argument("--hours", type=int, default=48, help="Lookback window in hours (default 48h)")
    parser.add_argument("--output-dir", type=str, default="data", help="Where to store CSV outputs")
    parser.add_argument("--no-db", action="store_true", help="Skip database upsert even if DATABASE_URL is set")
    args = parser.parse_args()

    try:
        run(hours=args.hours, output_dir=args.output_dir, no_db=args.no_db)
    except requests.HTTPError as exc:
        print(f"HTTP error from USGS: {exc}", file=sys.stderr)
        sys.exit(1)
    except Exception as exc:  # catch-all to avoid silent failures
        import traceback

        traceback.print_exc()
        print(f"Unexpected error: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
