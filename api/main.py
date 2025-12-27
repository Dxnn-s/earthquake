"""FastAPI service for V1 earthquake data (PostGIS, WGS84, UTC-only)."""
from __future__ import annotations

import datetime as dt
import json
import os
from typing import Any, Dict, Iterable, List, Optional, Tuple

import psycopg2
import psycopg2.extras
import psycopg2.pool
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse, StreamingResponse

# Load env locally for dev; container runs with env injected already.
load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")
API_PORT = int(os.getenv("API_PORT", "8000"))

app = FastAPI(title="GUIEP Earthquake API", version="0.1.0")
pool: Optional[psycopg2.pool.SimpleConnectionPool] = None


def to_utc(dt_value: Optional[dt.datetime]) -> Optional[dt.datetime]:
    if not dt_value:
        return None
    if dt_value.tzinfo is None:
        return dt_value.replace(tzinfo=dt.timezone.utc)
    return dt_value.astimezone(dt.timezone.utc)


def isoformat_z(dt_value: Optional[dt.datetime]) -> Optional[str]:
    if dt_value is None:
        return None
    return to_utc(dt_value).isoformat().replace("+00:00", "Z")


def isoformat_with_offset(dt_value: Optional[dt.datetime], offset_hours: Optional[int]) -> Optional[str]:
    if dt_value is None or offset_hours is None:
        return None
    tz = dt.timezone(dt.timedelta(hours=offset_hours))
    return dt_value.astimezone(tz).isoformat()


def get_pool() -> psycopg2.pool.SimpleConnectionPool:
    global pool
    if pool is None:
        if not DATABASE_URL:
            raise RuntimeError("DATABASE_URL is not configured")
        pool = psycopg2.pool.SimpleConnectionPool(
            1, 5, dsn=DATABASE_URL, cursor_factory=psycopg2.extras.RealDictCursor
        )
    return pool


def get_conn():
    conn = get_pool().getconn()
    try:
        yield conn
    finally:
        get_pool().putconn(conn)


@app.on_event("shutdown")
def close_pool() -> None:
    global pool
    if pool is not None:
        pool.closeall()
        pool = None


@app.get("/health")
def health(conn=Depends(get_conn)) -> Dict[str, str]:
    with conn.cursor() as cur:
        cur.execute("SELECT 1")
    return {"status": "ok"}


def parse_bbox(bbox: Optional[str]) -> Optional[Tuple[float, float, float, float]]:
    if not bbox:
        return None
    parts = bbox.split(",")
    if len(parts) != 4:
        raise ValueError("bbox must be minlon,minlat,maxlon,maxlat")
    minlon, minlat, maxlon, maxlat = map(float, parts)
    return minlon, minlat, maxlon, maxlat


def build_filters(
    start: Optional[dt.datetime],
    end: Optional[dt.datetime],
    minmag: Optional[float],
    maxmag: Optional[float],
    min_depth: Optional[float],
    max_depth: Optional[float],
    lat: Optional[float],
    lon: Optional[float],
    radius_km: Optional[float],
    bbox: Optional[str],
) -> (List[str], Dict[str, Any]):
    clauses: List[str] = []
    params: Dict[str, Any] = {}

    if start:
        clauses.append("time_utc >= %(start)s")
        params["start"] = to_utc(start)
    if end:
        clauses.append("time_utc <= %(end)s")
        params["end"] = to_utc(end)
    if minmag is not None:
        clauses.append("best_mag >= %(minmag)s")
        params["minmag"] = minmag
    if maxmag is not None:
        clauses.append("best_mag <= %(maxmag)s")
        params["maxmag"] = maxmag
    if min_depth is not None:
        clauses.append("best_depth_km >= %(min_depth)s")
        params["min_depth"] = min_depth
    if max_depth is not None:
        clauses.append("best_depth_km <= %(max_depth)s")
        params["max_depth"] = max_depth
    if lat is not None and lon is not None and radius_km is not None:
        clauses.append(
            "ST_DWithin(geom, ST_SetSRID(ST_MakePoint(%(lon)s, %(lat)s), 4326)::geography, %(radius_m)s)"
        )
        params.update({"lat": lat, "lon": lon, "radius_m": radius_km * 1000})
    bbox_parsed = parse_bbox(bbox) if bbox else None
    if bbox_parsed:
        minlon, minlat, maxlon, maxlat = bbox_parsed
        clauses.append(
            "ST_Intersects(geom, ST_MakeEnvelope(%(minlon)s, %(minlat)s, %(maxlon)s, %(maxlat)s, 4326)::geography)"
        )
        params.update({"minlon": minlon, "minlat": minlat, "maxlon": maxlon, "maxlat": maxlat})

    return clauses, params


def serialize_cluster(row: Dict[str, Any], utc_offset: Optional[int]) -> Dict[str, Any]:
    return {
        **row,
        "time_utc": isoformat_z(row.get("time_utc")),
        "time_local": isoformat_with_offset(row.get("time_utc"), utc_offset),
        "first_seen": isoformat_z(row.get("first_seen")),
        "last_updated": isoformat_z(row.get("last_updated")),
    }


def fetch_rows(
    conn,
    start: Optional[dt.datetime],
    end: Optional[dt.datetime],
    minmag: Optional[float],
    maxmag: Optional[float],
    min_depth: Optional[float],
    max_depth: Optional[float],
    lat: Optional[float],
    lon: Optional[float],
    radius_km: Optional[float],
    bbox: Optional[str],
    limit: int,
) -> List[Dict[str, Any]]:
    clauses, params = build_filters(start, end, minmag, maxmag, min_depth, max_depth, lat, lon, radius_km, bbox)
    where_sql = " WHERE " + " AND ".join(clauses) if clauses else ""
    sql = f"""
        SELECT v1_id, time_utc, latitude, longitude, best_mag, best_mag_type, best_depth_km, place,
               canonical_src, canonical_src_event_id, sources, first_seen, last_updated
        FROM earthquake_clusters_v1
        {where_sql}
        ORDER BY time_utc DESC
        LIMIT %(limit)s
    """
    params["limit"] = limit
    with conn.cursor() as cur:
        cur.execute(sql, params)
        rows = cur.fetchall()
    return rows


def rows_to_geojson(rows: Iterable[Dict[str, Any]], utc_offset: Optional[int]) -> Dict[str, Any]:
    features: List[Dict[str, Any]] = []
    for row in rows:
        features.append(
            {
                "type": "Feature",
                "id": row["v1_id"],
                "geometry": {
                    "type": "Point",
                    "coordinates": [row["longitude"], row["latitude"], row.get("best_depth_km")],
                },
                "properties": {
                    "time_utc": isoformat_z(row.get("time_utc")),
                    "time_local": isoformat_with_offset(row.get("time_utc"), utc_offset),
                    "best_mag": row.get("best_mag"),
                    "best_mag_type": row.get("best_mag_type"),
                    "place": row.get("place"),
                    "canonical_src": row.get("canonical_src"),
                    "canonical_src_event_id": row.get("canonical_src_event_id"),
                    "sources": row.get("sources"),
                    "first_seen": isoformat_z(row.get("first_seen")),
                    "last_updated": isoformat_z(row.get("last_updated")),
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}


def rows_to_json(rows: Iterable[Dict[str, Any]], utc_offset: Optional[int]) -> List[Dict[str, Any]]:
    serialized: List[Dict[str, Any]] = []
    for row in rows:
        serialized.append(
            {
                "v1_id": row["v1_id"],
                "time_utc": isoformat_z(row.get("time_utc")),
                "time_local": isoformat_with_offset(row.get("time_utc"), utc_offset),
                "latitude": row.get("latitude"),
                "longitude": row.get("longitude"),
                "best_mag": row.get("best_mag"),
                "best_mag_type": row.get("best_mag_type"),
                "best_depth_km": row.get("best_depth_km"),
                "place": row.get("place"),
                "canonical_src": row.get("canonical_src"),
                "canonical_src_event_id": row.get("canonical_src_event_id"),
                "sources": row.get("sources"),
                "first_seen": isoformat_z(row.get("first_seen")),
                "last_updated": isoformat_z(row.get("last_updated")),
            }
        )
    return serialized


@app.get("/v1/alerts")
def recent_alerts(limit: int = Query(20, ge=1, le=200)) -> List[Dict[str, Any]]:
    with get_pool().getconn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT af.v1_id, af.threshold, af.fired_at,
                       ec.time_utc, ec.latitude, ec.longitude, ec.best_mag, ec.best_mag_type,
                       ec.best_depth_km, ec.place, ec.canonical_src_event_id
                FROM alerts_fired af
                JOIN earthquake_clusters_v1 ec ON ec.v1_id = af.v1_id
                ORDER BY af.fired_at DESC
                LIMIT %s
                """,
                (limit,),
            )
            rows = cur.fetchall()
    alerts: List[Dict[str, Any]] = []
    for row in rows:
        alerts.append(
            {
                "v1_id": row["v1_id"],
                "threshold": float(row["threshold"]),
                "fired_at": isoformat_z(row.get("fired_at")),
                "time_utc": isoformat_z(row.get("time_utc")),
                "latitude": row.get("latitude"),
                "longitude": row.get("longitude"),
                "best_mag": row.get("best_mag"),
                "best_mag_type": row.get("best_mag_type"),
                "best_depth_km": row.get("best_depth_km"),
                "place": row.get("place"),
                "canonical_src_event_id": row.get("canonical_src_event_id"),
            }
        )
    return alerts


def rows_to_csv(rows: Iterable[Dict[str, Any]], utc_offset: Optional[int]) -> StreamingResponse:
    import csv
    import io

    buf = io.StringIO()
    writer = csv.writer(buf)
    header = [
        "v1_id",
        "time_utc",
        "time_local",
        "latitude",
        "longitude",
        "best_mag",
        "best_mag_type",
        "best_depth_km",
        "place",
        "canonical_src",
        "canonical_src_event_id",
        "sources",
        "first_seen",
        "last_updated",
    ]
    writer.writerow(header)
    for row in rows:
        writer.writerow(
            [
                row["v1_id"],
                isoformat_z(row.get("time_utc")),
                isoformat_with_offset(row.get("time_utc"), utc_offset),
                row.get("latitude"),
                row.get("longitude"),
                row.get("best_mag"),
                row.get("best_mag_type"),
                row.get("best_depth_km"),
                row.get("place"),
                row.get("canonical_src"),
                row.get("canonical_src_event_id"),
                json.dumps(row.get("sources") or []),
                isoformat_z(row.get("first_seen")),
                isoformat_z(row.get("last_updated")),
            ]
        )
    buf.seek(0)
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv")


@app.get("/v1/earthquakes")
def list_earthquakes(
    format: str = Query("geojson", pattern="^(json|geojson|csv)$"),
    start: Optional[dt.datetime] = Query(None, description="ISO8601 start time (UTC preferred)"),
    end: Optional[dt.datetime] = Query(None, description="ISO8601 end time (UTC preferred)"),
    minmag: Optional[float] = Query(None, description="Minimum magnitude"),
    maxmag: Optional[float] = Query(None, description="Maximum magnitude"),
    minDepthKm: Optional[float] = Query(None, description="Minimum depth (km)"),
    maxDepthKm: Optional[float] = Query(None, description="Maximum depth (km)"),
    bbox: Optional[str] = Query(None, description="Bounding box minlon,minlat,maxlon,maxlat"),
    lat: Optional[float] = Query(None, description="Latitude for radius filter (WGS84)"),
    lon: Optional[float] = Query(None, description="Longitude for radius filter (WGS84)"),
    radius_km: Optional[float] = Query(None, description="Radius (km) when lat/lon provided"),
    utc_offset: Optional[int] = Query(None, description="Offset hours to derive time_local"),
    limit: int = Query(200, ge=1, le=2000),
    conn=Depends(get_conn),
):
    if (lat is None) != (lon is None) or ((lat is not None or lon is not None) and radius_km is None):
        raise HTTPException(status_code=400, detail="lat, lon, and radius_km must be provided together")
    try:
        _ = parse_bbox(bbox) if bbox else None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    # Default window: last 24h when no start/end provided
    if start is None and end is None:
        end = dt.datetime.now(tz=dt.timezone.utc)
        start = end - dt.timedelta(hours=24)
    elif start is not None and end is None:
        end = dt.datetime.now(tz=dt.timezone.utc)

    rows = fetch_rows(conn, start, end, minmag, maxmag, minDepthKm, maxDepthKm, lat, lon, radius_km, bbox, limit)

    if format == "geojson":
        return JSONResponse(rows_to_geojson(rows, utc_offset))
    if format == "csv":
        return rows_to_csv(rows, utc_offset)
    return rows_to_json(rows, utc_offset)


@app.get("/v1/earthquakes/{v1_id}")
def get_earthquake(v1_id: str, conn=Depends(get_conn)):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT v1_id, time_utc, latitude, longitude, best_depth_km, best_mag, best_mag_type, place,
                   canonical_src, canonical_src_event_id, sources, first_seen, last_updated
            FROM earthquake_clusters_v1
            WHERE v1_id = %s
            """,
            (v1_id,),
        )
        row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="v1_id not found")
    return serialize_cluster(row, utc_offset=None)


@app.get("/v1/nearby")
def nearby(
    lat: float = Query(..., description="Latitude (WGS84)"),
    lon: float = Query(..., description="Longitude (WGS84)"),
    radius_km: float = Query(100.0, gt=0, description="Search radius km"),
    limit: int = Query(50, ge=1, le=2000),
    utc_offset: Optional[int] = Query(None, description="Offset hours to derive time_local"),
    conn=Depends(get_conn),
):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT v1_id, time_utc, latitude, longitude, best_depth_km, best_mag, best_mag_type, place,
                   canonical_src, canonical_src_event_id, sources, first_seen, last_updated,
                   ST_Distance(geom, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography) / 1000.0 AS distance_km
            FROM earthquake_clusters_v1
            WHERE ST_DWithin(geom, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s)
            ORDER BY distance_km ASC
            LIMIT %s
            """,
            (lon, lat, lon, lat, radius_km * 1000, limit),
        )
        rows = cur.fetchall()
    serialized: List[Dict[str, Any]] = []
    for row in rows:
        time_utc = row.get("time_utc")
        serialized.append(
            {
                **row,
                "time_utc": isoformat_z(time_utc),
                "time_local": isoformat_with_offset(time_utc, utc_offset),
            }
        )
    return serialized


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("api.main:app", host="0.0.0.0", port=API_PORT, reload=True)
