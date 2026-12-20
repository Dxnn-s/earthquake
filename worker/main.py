"""Poll USGS, ingest V0 rows, and update V1 deduped clusters."""
from __future__ import annotations

import datetime as dt
import json
import os
import smtplib
import time
import uuid
from email.mime.text import MIMEText
from typing import Any, Dict, List, Optional, Tuple

import requests
from dotenv import load_dotenv

load_dotenv()

from worker.db import get_conn
from worker.usgs_client import fetch

# Dedup tolerances (env-configurable)
STRICT_TIME_S = int(os.getenv("DEDUP_STRICT_TIME_S", "5"))
STRICT_DIST_KM = float(os.getenv("DEDUP_STRICT_DIST_KM", "15"))
RELAXED_TIME_S = int(os.getenv("DEDUP_RELAXED_TIME_S", "60"))
RELAXED_DIST_KM = float(os.getenv("DEDUP_RELAXED_DIST_KM", "25"))
RELAXED_MAG_DIFF = float(os.getenv("DEDUP_RELAXED_MAG_DIFF", "0.3"))
SEARCH_TIME_WINDOW_S = max(RELAXED_TIME_S, 60)
ALERT_MAG_THRESHOLD = float(os.getenv("ALERT_MAG_THRESHOLD", "5.5"))
ALERT_WEBHOOK_URL = os.getenv("ALERT_WEBHOOK_URL")
ALERT_WEBHOOK_KIND = os.getenv("ALERT_WEBHOOK_KIND", "auto").lower()
ALERT_EMAIL_TO = os.getenv("ALERT_EMAIL_TO")
ALERT_SMS_TO = os.getenv("ALERT_SMS_TO")
TWILIO_ACCOUNT_SID = os.getenv("TWILIO_ACCOUNT_SID")
TWILIO_AUTH_TOKEN = os.getenv("TWILIO_AUTH_TOKEN")
TWILIO_FROM_NUMBER = os.getenv("TWILIO_FROM_NUMBER")
TWILIO_TO_NUMBERS = os.getenv("TWILIO_TO_NUMBERS")
PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")
# Reports older than the look-back that never got clustered (a killed run) are
# backfilled this many per run, without alerts.
ORPHAN_BACKFILL_LIMIT = int(os.getenv("ORPHAN_BACKFILL_LIMIT", "200"))

# Storage alert settings
DB_STORAGE_WARN_MB = float(os.getenv("DB_STORAGE_WARN_MB", "400"))
SMTP_HOST = os.getenv("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER")
SMTP_PASS = os.getenv("SMTP_PASS")
STORAGE_ALERT_EMAIL = os.getenv("STORAGE_ALERT_EMAIL")
_STORAGE_ALERT_INTERVAL_H = 6

_last_storage_alert: Optional[dt.datetime] = None


def split_recipients(value: Optional[str]) -> List[str]:
    if not value:
        return []
    return [item.strip() for item in value.replace(";", ",").split(",") if item.strip()]


def _send_storage_email(used_mb: float, warn_mb: float) -> None:
    if not SMTP_USER or not SMTP_PASS or not STORAGE_ALERT_EMAIL:
        print("[storage] SMTP not configured - set SMTP_USER, SMTP_PASS, STORAGE_ALERT_EMAIL to enable email alerts.")
        return
    subject = f"[Earthquake DB] Storage warning: {used_mb:.0f} MB used"
    body = (
        f"Your Supabase database is using {used_mb:.1f} MB, "
        f"which has exceeded the warning threshold of {warn_mb:.0f} MB.\n\n"
        f"Review your usage at https://supabase.com/dashboard to avoid unexpected per-GB charges."
    )
    msg = MIMEText(body)
    msg["Subject"] = subject
    msg["From"] = SMTP_USER
    msg["To"] = STORAGE_ALERT_EMAIL
    try:
        with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as smtp:
            smtp.starttls()
            smtp.login(SMTP_USER, SMTP_PASS)
            smtp.sendmail(SMTP_USER, [STORAGE_ALERT_EMAIL], msg.as_string())
        print(f"[storage] Alert email sent to {STORAGE_ALERT_EMAIL} ({used_mb:.1f} MB used)")
    except Exception as exc:
        print(f"[storage] Failed to send alert email: {exc}")


def check_db_storage() -> None:
    global _last_storage_alert
    now = dt.datetime.now(tz=dt.timezone.utc)
    if _last_storage_alert and (now - _last_storage_alert).total_seconds() < _STORAGE_ALERT_INTERVAL_H * 3600:
        return
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT pg_database_size(current_database()) AS size_bytes")
                row = cur.fetchone()
                if row is None:
                    return
                size_mb = row["size_bytes"] / (1024 * 1024)
        print(f"[storage] {size_mb:.1f} MB used (warn at {DB_STORAGE_WARN_MB:.0f} MB)")
        if size_mb >= DB_STORAGE_WARN_MB:
            _send_storage_email(size_mb, DB_STORAGE_WARN_MB)
            _last_storage_alert = now
    except Exception as exc:
        print(f"[storage] Failed to check DB size: {exc}")


def parse_millis_timestamp(value: Optional[float]) -> Optional[dt.datetime]:
    if value is None:
        return None
    try:
        return dt.datetime.fromtimestamp(value / 1000, tz=dt.timezone.utc)
    except Exception:
        return None


def normalize_feature(feature: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    props = feature.get("properties") or {}
    geom = feature.get("geometry") or {}
    coords = geom.get("coordinates") or []
    if len(coords) < 2:
        return None
    lon, lat = coords[0], coords[1]
    depth = coords[2] if len(coords) > 2 else None
    time_utc = parse_millis_timestamp(props.get("time"))
    updated_src = parse_millis_timestamp(props.get("updated")) or parse_millis_timestamp(props.get("time"))
    if time_utc is None or lat is None or lon is None:
        return None
    return {
        "src": "USGS",
        "src_event_id": feature.get("id"),
        "time_utc": time_utc,
        "updated_src": updated_src,
        "latitude": lat,
        "longitude": lon,
        "depth_km": depth,
        "mag": props.get("mag"),
        "mag_type": props.get("magType"),
        "place": props.get("place"),
        "status": props.get("status"),
        "raw": feature,
    }


def upsert_feature(conn, ev: Dict[str, Any]) -> Tuple[bool, bool, Optional[int]]:
    """Insert raw + normalized rows; returns (inserted_raw, inserted_norm, v0_id)."""
    with conn.cursor() as cur:
        import json as _json

        cur.execute(
            """
            WITH ins AS (
                INSERT INTO v0_raw (src, src_event_id, updated_src, payload)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (src, src_event_id, updated_src) DO NOTHING
                RETURNING id
            )
            SELECT
                COALESCE((SELECT id FROM ins),
                         (SELECT id FROM v0_raw WHERE src=%s AND src_event_id=%s AND updated_src=%s LIMIT 1)) AS id,
                EXISTS (SELECT 1 FROM ins) AS inserted
            """,
            (
                ev["src"],
                ev["src_event_id"],
                ev.get("updated_src"),
                _json.dumps(ev["raw"]),
                ev["src"],
                ev["src_event_id"],
                ev.get("updated_src"),
            ),
        )
        row = cur.fetchone()
        raw_id = row["id"]
        inserted_raw = row["inserted"]

        if raw_id is None:
            return False, False, None

        cur.execute(
            """
            INSERT INTO earthquakes_v0 (
                v0_id, src, src_event_id, time_utc, updated_src, latitude, longitude, depth_km,
                mag, mag_type, place, status, geom
            )
            VALUES (
                %s, %s, %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s,
                ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography
            )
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
                ev.get("status"),
                ev["longitude"],
                ev["latitude"],
            ),
        )
        inserted_norm = cur.rowcount > 0
    conn.commit()
    return inserted_raw, inserted_norm, raw_id


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return distance in kilometers between two lat/lon points."""
    from math import asin, cos, radians, sin, sqrt

    r = 6371.0
    dlat = radians(lat2 - lat1)
    dlon = radians(lon2 - lon1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon / 2) ** 2
    return 2 * r * asin(sqrt(a))


def load_event(conn, v0_id: int) -> Optional[Dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT v0_id, src, src_event_id, time_utc, updated_src, latitude, longitude, depth_km,
                   mag, mag_type, place, status
            FROM earthquakes_v0
            WHERE v0_id = %s
            """,
            (v0_id,),
        )
        row = cur.fetchone()
    return row


def find_candidate_clusters(conn, ev: Dict[str, Any]) -> List[Dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT v1_id, time_utc, latitude, longitude, best_mag,
                   ST_Distance(geom, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography) AS dist_m
            FROM earthquake_clusters_v1
            WHERE time_utc BETWEEN %s - MAKE_INTERVAL(secs => %s) AND %s + MAKE_INTERVAL(secs => %s)
              AND ST_DWithin(geom, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s)
            ORDER BY dist_m ASC, time_utc ASC
            """,
            (
                ev["longitude"],
                ev["latitude"],
                ev["time_utc"],
                SEARCH_TIME_WINDOW_S,
                ev["time_utc"],
                SEARCH_TIME_WINDOW_S,
                ev["longitude"],
                ev["latitude"],
                RELAXED_DIST_KM * 1000,
            ),
        )
        rows = cur.fetchall()
    return rows or []


def find_existing_cluster_for_source(conn, ev: Dict[str, Any]) -> Optional[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT m.v1_id
            FROM earthquakes_v0 ev
            JOIN v1_membership m ON m.v0_id = ev.v0_id
            WHERE ev.src = %s
              AND ev.src_event_id = %s
            ORDER BY ev.updated_src DESC NULLS LAST, ev.time_utc DESC
            LIMIT 1
            """,
            (ev["src"], ev["src_event_id"]),
        )
        row = cur.fetchone()
    return row["v1_id"] if row else None


def classify_match(ev: Dict[str, Any], cluster: Dict[str, Any]) -> Optional[str]:
    dt_seconds = abs((ev["time_utc"] - cluster["time_utc"]).total_seconds())
    dist_km = (cluster["dist_m"] or 0.0) / 1000.0
    ev_mag = ev.get("mag")
    cl_mag = cluster.get("best_mag")
    mag_diff_ok = True
    if ev_mag is not None and cl_mag is not None:
        mag_diff_ok = abs(ev_mag - cl_mag) <= RELAXED_MAG_DIFF
    if dt_seconds <= STRICT_TIME_S and dist_km <= STRICT_DIST_KM:
        return "strict"
    if dt_seconds <= RELAXED_TIME_S and dist_km <= RELAXED_DIST_KM and mag_diff_ok:
        return "relaxed"
    return None


def serialize_source(ev: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "src": ev["src"],
        "src_event_id": ev["src_event_id"],
        "time_utc": ev["time_utc"].isoformat().replace("+00:00", "Z"),
        "updated_src": ev["updated_src"].isoformat().replace("+00:00", "Z") if ev.get("updated_src") else None,
        "mag": ev.get("mag"),
        "depth_km": ev.get("depth_km"),
        "lat": ev.get("latitude"),
        "lon": ev.get("longitude"),
    }


def recompute_cluster(conn, v1_id: str) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT ev.v0_id, ev.src, ev.src_event_id, ev.time_utc, ev.updated_src, ev.latitude, ev.longitude,
                   ev.depth_km, ev.mag, ev.mag_type, ev.place
            FROM v1_membership m
            JOIN earthquakes_v0 ev ON ev.v0_id = m.v0_id
            WHERE m.v1_id = %s
            """,
            (v1_id,),
        )
        events = cur.fetchall()
        cur.execute(
            "SELECT first_seen FROM earthquake_clusters_v1 WHERE v1_id = %s",
            (v1_id,),
        )
        row = cur.fetchone()
        first_seen_existing = row["first_seen"] if row else None

    if not events:
        return

    def updated_key(ev: Dict[str, Any]) -> dt.datetime:
        return ev.get("updated_src") or ev["time_utc"]

    canonical = max(events, key=updated_key)
    best_mag = canonical.get("mag")
    if best_mag is None:
        mags = [e["mag"] for e in events if e.get("mag") is not None]
        best_mag = max(mags) if mags else None

    last_updated = max(updated_key(e) for e in events)
    sources = [serialize_source(e) for e in events]
    first_seen = first_seen_existing or dt.datetime.now(tz=dt.timezone.utc)

    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE earthquake_clusters_v1
            SET time_utc = %s,
                latitude = %s,
                longitude = %s,
                best_depth_km = %s,
                best_mag = %s,
                best_mag_type = %s,
                place = %s,
                canonical_src = %s,
                canonical_src_event_id = %s,
                sources = %s,
                first_seen = LEAST(COALESCE(first_seen, %s), %s),
                last_updated = %s,
                geom = ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography
            WHERE v1_id = %s
            """,
            (
                canonical["time_utc"],
                canonical["latitude"],
                canonical["longitude"],
                canonical.get("depth_km"),
                best_mag,
                canonical.get("mag_type"),
                canonical.get("place"),
                "USGS",
                canonical.get("src_event_id"),
                json.dumps(sources),
                first_seen,
                canonical["time_utc"],
                last_updated,
                canonical["longitude"],
                canonical["latitude"],
                v1_id,
            ),
        )
    conn.commit()


def create_cluster(conn, ev: Dict[str, Any]) -> str:
    v1_id = str(uuid.uuid4())
    sources = [serialize_source(ev)]
    now = dt.datetime.now(tz=dt.timezone.utc)
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO earthquake_clusters_v1 (
                v1_id, time_utc, latitude, longitude, best_depth_km, best_mag, best_mag_type, place,
                canonical_src, canonical_src_event_id, sources, first_seen, last_updated, geom
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography)
            """,
            (
                v1_id,
                ev["time_utc"],
                ev["latitude"],
                ev["longitude"],
                ev.get("depth_km"),
                ev.get("mag"),
                ev.get("mag_type"),
                ev.get("place"),
                "USGS",
                ev.get("src_event_id"),
                json.dumps(sources),
                now,
                ev.get("updated_src") or ev["time_utc"],
                ev["longitude"],
                ev["latitude"],
            ),
        )
    conn.commit()
    return v1_id


def attach_membership(conn, v0_id: int, v1_id: str) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO v1_membership (v0_id, v1_id)
            VALUES (%s, %s)
            ON CONFLICT (v0_id) DO UPDATE SET v1_id = EXCLUDED.v1_id
            """,
            (v0_id, v1_id),
        )
    conn.commit()


def fetch_cluster(conn, v1_id: str) -> Optional[Dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT v1_id, time_utc, latitude, longitude, best_depth_km, best_mag, best_mag_type,
                   place, canonical_src, canonical_src_event_id
            FROM earthquake_clusters_v1
            WHERE v1_id = %s
            """,
            (v1_id,),
        )
        row = cur.fetchone()
    return row


def alert_already_fired(conn, v1_id: str, threshold: float) -> bool:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT 1 FROM alerts_fired
            WHERE v1_id = %s AND threshold = %s
            """,
            (v1_id, threshold),
        )
        row = cur.fetchone()
    return bool(row)


def record_alert(conn, v1_id: str, threshold: float) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO alerts_fired (v1_id, canonical_src_event_id, threshold)
            SELECT %s, canonical_src_event_id, %s
            FROM earthquake_clusters_v1
            WHERE v1_id = %s
            ON CONFLICT DO NOTHING
            """,
            (v1_id, threshold, v1_id),
        )
    conn.commit()


def reserve_global_alert(conn, v1_id: str, threshold: float, source_event_id: Optional[str] = None) -> bool:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO alerts_fired (v1_id, canonical_src_event_id, threshold)
            VALUES (%s, %s, %s)
            ON CONFLICT DO NOTHING
            RETURNING 1
            """,
            (v1_id, source_event_id, threshold),
        )
        reserved = cur.fetchone() is not None
    conn.commit()
    return reserved


def alert_title(payload: Dict[str, Any]) -> str:
    mag = payload.get("best_mag")
    place = payload.get("place") or "Unknown location"
    mag_text = f"M{float(mag):.1f}" if mag is not None else "M?"
    return f"{mag_text} earthquake - {place}"


def alert_body(payload: Dict[str, Any]) -> str:
    depth = payload.get("best_depth_km")
    depth_text = f"{float(depth):.1f} km" if depth is not None else "unknown"
    return (
        f"{alert_title(payload)}\n"
        f"Time: {payload.get('time_utc') or 'unknown'}\n"
        f"Depth: {depth_text}\n"
        f"Coordinates: {payload.get('lat')}, {payload.get('lon')}\n"
        f"Event ID: {payload.get('canonical_src_event_id') or payload.get('v1_id')}"
    )


def alert_sms_body(payload: Dict[str, Any]) -> str:
    mag = payload.get("best_mag")
    place = payload.get("place") or "Unknown location"
    depth = payload.get("best_depth_km")
    mag_text = f"M{float(mag):.1f}" if mag is not None else "M?"
    depth_text = f", {float(depth):.0f}km deep" if depth is not None else ""
    return f"Earthquake {mag_text}: {place}{depth_text}. {payload.get('time_utc') or ''}".strip()


def infer_webhook_kind(url: str) -> str:
    if ALERT_WEBHOOK_KIND in {"discord", "slack", "generic"}:
        return ALERT_WEBHOOK_KIND
    lowered = url.lower()
    if "discord.com/api/webhooks" in lowered or "discordapp.com/api/webhooks" in lowered:
        return "discord"
    if "hooks.slack.com" in lowered:
        return "slack"
    return "generic"


def build_webhook_payload(payload: Dict[str, Any], kind: str) -> Dict[str, Any]:
    title = alert_title(payload)
    body = alert_body(payload)
    if kind == "discord":
        return {
            "content": f"Earthquake alert: {title}",
            "embeds": [
                {
                    "title": title,
                    "description": body,
                    "color": 15158332,
                }
            ],
        }
    if kind == "slack":
        return {
            "text": f"Earthquake alert: {title}",
            "blocks": [
                {"type": "section", "text": {"type": "mrkdwn", "text": f"*Earthquake alert*\n{body}"}},
            ],
        }
    return payload


def send_webhook(payload: Dict[str, Any]) -> None:
    if not ALERT_WEBHOOK_URL:
        return
    try:
        kind = infer_webhook_kind(ALERT_WEBHOOK_URL)
        resp = requests.post(ALERT_WEBHOOK_URL, json=build_webhook_payload(payload, kind), timeout=10)
        resp.raise_for_status()
        print(f"[alerts] {kind} webhook sent for v1_id={payload.get('v1_id')}")
    except Exception as exc:
        print(f"[alerts] webhook failed: {exc}")


def send_smtp_message(recipients: List[str], subject: str, body: str, label: str) -> bool:
    if not recipients:
        return False
    if not SMTP_USER or not SMTP_PASS:
        print(f"[alerts] SMTP not configured - set SMTP_USER and SMTP_PASS to enable {label}.")
        return False
    msg = MIMEText(body)
    msg["Subject"] = subject
    msg["From"] = SMTP_USER
    msg["To"] = ", ".join(recipients)
    try:
        with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as smtp:
            smtp.starttls()
            smtp.login(SMTP_USER, SMTP_PASS)
            smtp.sendmail(SMTP_USER, recipients, msg.as_string())
        print(f"[alerts] {label} sent to {len(recipients)} recipient(s)")
        return True
    except Exception as exc:
        print(f"[alerts] {label} failed: {exc}")
        return False


def send_alert_email(payload: Dict[str, Any], recipients: Optional[List[str]] = None) -> bool:
    recipients = recipients if recipients is not None else split_recipients(ALERT_EMAIL_TO)
    return send_smtp_message(
        recipients,
        f"[Earthquake Alert] {alert_title(payload)}",
        alert_body(payload),
        "email",
    )


def send_alert_sms(payload: Dict[str, Any], recipients: Optional[List[str]] = None) -> bool:
    recipients = recipients if recipients is not None else split_recipients(ALERT_SMS_TO)
    return send_smtp_message(
        recipients,
        f"Earthquake {payload.get('best_mag') or ''}".strip(),
        alert_sms_body(payload),
        "sms",
    )


def send_twilio_sms(payload: Dict[str, Any], recipients: Optional[List[str]] = None) -> bool:
    recipients = recipients if recipients is not None else split_recipients(TWILIO_TO_NUMBERS)
    if not recipients:
        return False
    if not TWILIO_ACCOUNT_SID or not TWILIO_AUTH_TOKEN or not TWILIO_FROM_NUMBER:
        print("[alerts] Twilio not configured - set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER.")
        return False
    url = f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_ACCOUNT_SID}/Messages.json"
    sent = 0
    for to_number in recipients:
        try:
            resp = requests.post(
                url,
                data={
                    "From": TWILIO_FROM_NUMBER,
                    "To": to_number,
                    "Body": alert_sms_body(payload),
                },
                auth=(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN),
                timeout=10,
            )
            resp.raise_for_status()
            sent += 1
        except Exception as exc:
            print(f"[alerts] Twilio SMS failed for {to_number}: {exc}")
    if sent:
        print(f"[alerts] Twilio SMS sent to {sent} recipient(s)")
    return sent > 0


def subscription_matches(sub: Dict[str, Any], payload: Dict[str, Any]) -> bool:
    """Magnitude + region check. Region filtering for polygon / bbox runs at the SQL
    layer in load_matching_subscriptions; this function keeps a defensive check for
    the legacy circle and worldwide modes so callers outside that loader stay safe.
    """
    mag = payload.get("best_mag")
    if mag is None or float(mag) < float(sub["min_mag"]):
        return False
    mode = (sub.get("region_mode") or "").lower()
    if not mode:
        # Legacy row: infer from columns.
        if sub.get("latitude") is None or sub.get("longitude") is None or sub.get("radius_km") is None:
            mode = "worldwide"
        else:
            mode = "circle"
    if mode == "worldwide":
        return True
    if payload.get("lat") is None or payload.get("lon") is None:
        return False
    if mode == "circle":
        if sub.get("latitude") is None or sub.get("longitude") is None or sub.get("radius_km") is None:
            return False
        return haversine_km(
            float(sub["latitude"]), float(sub["longitude"]),
            float(payload["lat"]), float(payload["lon"]),
        ) <= float(sub["radius_km"])
    # bbox / polygon: SQL already verified ST_Intersects; trust it.
    return True


def load_matching_subscriptions(conn, payload: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Spatial + magnitude filter at the SQL layer so polygon / bbox / circle /
    worldwide all share one path. Event lat/lon may be None for catalog-only
    payloads; in that case only worldwide subscriptions match.
    """
    event_lon = payload.get("lon")
    event_lat = payload.get("lat")
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, email, phone_e164, sms_gateway, min_mag, latitude, longitude, radius_km,
                   email_enabled, sms_enabled, unsubscribe_token, delivery_mode, region_mode
            FROM alert_subscriptions
            WHERE confirmed_at IS NOT NULL
              AND unsubscribed_at IS NULL
              AND paused_at IS NULL
              AND COALESCE(delivery_mode, 'instant') = 'instant'
              AND min_mag <= %s
              AND (
                COALESCE(region_mode, 'worldwide') = 'worldwide'
                OR (
                  COALESCE(region_mode, 'circle') = 'circle'
                  AND latitude IS NOT NULL AND longitude IS NOT NULL AND radius_km IS NOT NULL
                  AND %s IS NOT NULL AND %s IS NOT NULL
                  AND ST_DWithin(
                    ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography,
                    ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
                    radius_km * 1000
                  )
                )
                OR (
                  region_mode IN ('bbox', 'polygon')
                  AND region_geom IS NOT NULL
                  AND %s IS NOT NULL AND %s IS NOT NULL
                  AND ST_Intersects(
                    region_geom,
                    ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography
                  )
                )
              )
            """,
            (
                payload.get("best_mag") or 0,
                event_lon, event_lat, event_lon, event_lat,
                event_lon, event_lat, event_lon, event_lat,
            ),
        )
        rows = cur.fetchall() or []
    return [row for row in rows if subscription_matches(row, payload)]


def normalize_recipient(value: Optional[str]) -> str:
    return str(value or "").strip().lower()


def filter_legacy_recipients(recipients: List[str], subscription_values: List[Optional[str]], label: str) -> List[str]:
    subscription_set = {normalize_recipient(value) for value in subscription_values if normalize_recipient(value)}
    filtered = [recipient for recipient in recipients if normalize_recipient(recipient) not in subscription_set]
    skipped = len(recipients) - len(filtered)
    if skipped:
        print(f"[alerts] skipped {skipped} legacy {label} recipient(s) already covered by matching subscriptions")
    return filtered


def subscription_alert_already_sent(conn, subscription_id: str, payload: Dict[str, Any], threshold: float) -> bool:
    source_event_id = payload.get("canonical_src_event_id")
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT 1 FROM subscription_alerts_sent
            WHERE subscription_id = %s AND v1_id = %s AND threshold = %s
            """,
            (subscription_id, payload["v1_id"], threshold),
        )
        if cur.fetchone():
            return True
        if not source_event_id:
            return False
        cur.execute(
            """
            SELECT 1
            FROM subscription_alerts_sent sent
            JOIN earthquake_clusters_v1 cluster ON cluster.v1_id = sent.v1_id
            WHERE sent.subscription_id = %s
              AND sent.threshold = %s
              AND (
                sent.canonical_src_event_id = %s
                OR cluster.canonical_src_event_id = %s
              )
            LIMIT 1
            """,
            (subscription_id, threshold, source_event_id, source_event_id),
        )
        return bool(cur.fetchone())


def record_subscription_alert(conn, subscription_id: str, v1_id: str, threshold: float) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO subscription_alerts_sent (subscription_id, v1_id, canonical_src_event_id, threshold)
            SELECT %s, %s, canonical_src_event_id, %s
            FROM earthquake_clusters_v1
            WHERE v1_id = %s
            ON CONFLICT DO NOTHING
            """,
            (subscription_id, v1_id, threshold, v1_id),
        )
    conn.commit()


def reserve_subscription_alert(conn, subscription_id: str, payload: Dict[str, Any], threshold: float) -> bool:
    if subscription_alert_already_sent(conn, subscription_id, payload, threshold):
        return False
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO subscription_alerts_sent (subscription_id, v1_id, canonical_src_event_id, threshold)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT DO NOTHING
            RETURNING 1
            """,
            (subscription_id, payload["v1_id"], payload.get("canonical_src_event_id"), threshold),
        )
        reserved = cur.fetchone() is not None
    conn.commit()
    return reserved


def release_subscription_alert(conn, subscription_id: str, v1_id: str, threshold: float) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            DELETE FROM subscription_alerts_sent
            WHERE subscription_id = %s
              AND v1_id = %s
              AND threshold = %s
            """,
            (subscription_id, v1_id, threshold),
        )
    conn.commit()


def mask_recipient(value: Optional[str]) -> str:
    raw = str(value or "")
    if not raw:
        return ""
    if "@" in raw:
        name, _, domain = raw.partition("@")
        return f"{name[:2]}***@{domain or 'unknown'}"
    return f"{raw[:3]}***{raw[-2:]}"


def record_delivery_log(
    conn,
    sub: Dict[str, Any],
    payload: Dict[str, Any],
    channel: str,
    status: str,
    recipient: Optional[str],
    error: Optional[str] = None,
) -> None:
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO alert_delivery_logs (
                    subscription_id, v1_id, event_label, channel, status, recipient_hint, error_message
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    sub.get("id"),
                    payload.get("v1_id"),
                    alert_title(payload),
                    channel,
                    status,
                    mask_recipient(recipient),
                    str(error)[:500] if error else None,
                ),
            )
        conn.commit()
    except Exception as exc:
        print(f"[alerts] failed to record delivery log: {exc}")


def subscription_body(payload: Dict[str, Any], sub: Dict[str, Any]) -> str:
    unsubscribe_url = f"{PUBLIC_BASE_URL}/api/unsubscribe?token={sub['unsubscribe_token']}" if PUBLIC_BASE_URL else ""
    extra = f"\n\nUnsubscribe: {unsubscribe_url}" if unsubscribe_url else ""
    return alert_body(payload) + extra


def send_subscription_alert(conn, sub: Dict[str, Any], payload: Dict[str, Any]) -> None:
    threshold = float(sub["min_mag"])
    if not reserve_subscription_alert(conn, sub["id"], payload, threshold):
        return
    delivered = False
    if sub.get("email_enabled") and sub.get("email"):
        sent = send_smtp_message(
            [sub["email"]],
            f"[Earthquake Alert] {alert_title(payload)}",
            subscription_body(payload, sub),
            "subscription email",
        )
        record_delivery_log(conn, sub, payload, "email", "sent" if sent else "failed", sub["email"])
        delivered = sent or delivered
    sms_recipients = []
    if sub.get("sms_enabled") and sub.get("sms_gateway"):
        sms_recipients.append(sub["sms_gateway"])
    if sms_recipients:
        sent = send_smtp_message(
            sms_recipients,
            f"Earthquake {payload.get('best_mag') or ''}".strip(),
            alert_sms_body(payload),
            "subscription sms",
        )
        for recipient in sms_recipients:
            record_delivery_log(conn, sub, payload, "sms_gateway", "sent" if sent else "failed", recipient)
        delivered = sent or delivered
    if sub.get("sms_enabled") and sub.get("phone_e164") and not sub.get("sms_gateway"):
        sent = send_twilio_sms_to([sub["phone_e164"]], payload, "subscription Twilio SMS")
        record_delivery_log(conn, sub, payload, "twilio", "sent" if sent else "failed", sub["phone_e164"])
        delivered = sent or delivered
    if not delivered:
        release_subscription_alert(conn, sub["id"], payload["v1_id"], threshold)
        print(f"[alerts] subscription delivery failed; not recording sent subscription_id={sub['id']} v1_id={payload['v1_id']}")


def digest_window(mode: str) -> dt.timedelta:
    return dt.timedelta(days=7 if mode == "weekly" else 1)


def load_due_digest_subscriptions(conn) -> List[Dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, email, min_mag, latitude, longitude, radius_km, manage_token, unsubscribe_token,
                   delivery_mode, last_digest_sent_at, region_mode,
                   ST_AsEWKT(region_geom) AS region_geom_ewkt
            FROM alert_subscriptions
            WHERE confirmed_at IS NOT NULL
              AND unsubscribed_at IS NULL
              AND paused_at IS NULL
              AND email_enabled IS TRUE
              AND email IS NOT NULL
              AND COALESCE(delivery_mode, 'instant') IN ('daily', 'weekly')
              AND (
                last_digest_sent_at IS NULL
                OR (delivery_mode = 'daily' AND last_digest_sent_at <= NOW() - INTERVAL '24 hours')
                OR (delivery_mode = 'weekly' AND last_digest_sent_at <= NOW() - INTERVAL '7 days')
              )
            ORDER BY last_digest_sent_at NULLS FIRST, created_at
            LIMIT 50
            """
        )
        return cur.fetchall() or []


def load_digest_events(conn, sub: Dict[str, Any], since: dt.datetime) -> List[Dict[str, Any]]:
    params: List[Any] = [since, sub.get("min_mag") or 0]
    location_filter = ""
    mode = (sub.get("region_mode") or "").lower()
    # Infer legacy rows that pre-date region_mode.
    if not mode:
        mode = "circle" if (sub.get("latitude") is not None and sub.get("longitude") is not None and sub.get("radius_km") is not None) else "worldwide"
    if mode == "circle" and sub.get("latitude") is not None and sub.get("longitude") is not None and sub.get("radius_km") is not None:
        location_filter = """
          AND ST_DWithin(
            geom,
            ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
            %s * 1000
          )
        """
        params.extend([sub["longitude"], sub["latitude"], sub["radius_km"]])
    elif mode in ("bbox", "polygon") and sub.get("region_geom_ewkt"):
        location_filter = """
          AND ST_Intersects(
            ST_GeogFromText(%s),
            geom
          )
        """
        params.append(sub["region_geom_ewkt"])
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT v1_id, time_utc, best_mag, best_depth_km, place, canonical_src_event_id
            FROM earthquake_clusters_v1
            WHERE time_utc >= %s
              AND best_mag >= %s
              {location_filter}
            ORDER BY time_utc DESC
            LIMIT 50
            """,
            params,
        )
        return cur.fetchall() or []


def digest_body(sub: Dict[str, Any], events: List[Dict[str, Any]], since: dt.datetime) -> str:
    mode = sub.get("delivery_mode") or "daily"
    lines = [
        f"Your {mode} earthquake alert digest",
        f"Since: {since.isoformat()}",
        f"Threshold: M{float(sub.get('min_mag') or 0):.1f}+",
        "",
    ]
    for event in events[:12]:
        mag = event.get("best_mag")
        depth = event.get("best_depth_km")
        lines.append(
            f"- M{float(mag):.1f} {event.get('place') or 'Unknown location'} "
            f"at {event.get('time_utc')} "
            f"({float(depth):.1f} km deep)" if depth is not None else
            f"- M{float(mag):.1f} {event.get('place') or 'Unknown location'} at {event.get('time_utc')}"
        )
    if len(events) > 12:
        lines.append(f"- Plus {len(events) - 12} more event(s).")
    if PUBLIC_BASE_URL:
        lines.extend(["", f"Manage alerts: {PUBLIC_BASE_URL}/api/manage?token={sub.get('manage_token') or sub['unsubscribe_token']}"])
    return "\n".join(lines)


def mark_digest_checked(conn, sub: Dict[str, Any], status: str, error: Optional[str] = None) -> None:
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE alert_subscriptions SET last_digest_sent_at = NOW(), updated_at = NOW() WHERE id = %s",
            (sub["id"],),
        )
    record_delivery_log(
        conn,
        sub,
        {"v1_id": None, "best_mag": None, "place": f"{sub.get('delivery_mode') or 'daily'} digest"},
        "email_digest",
        status,
        sub.get("email"),
        error,
    )


def send_due_digests(conn) -> int:
    sent_count = 0
    now = dt.datetime.now(tz=dt.timezone.utc)
    for sub in load_due_digest_subscriptions(conn):
        mode = sub.get("delivery_mode") or "daily"
        since = sub.get("last_digest_sent_at") or (now - digest_window(mode))
        events = load_digest_events(conn, sub, since)
        if not events:
            mark_digest_checked(conn, sub, "skipped")
            continue
        try:
            sent = send_smtp_message(
                [sub["email"]],
                f"[Earthquake Digest] {len(events)} event(s) M{float(sub.get('min_mag') or 0):.1f}+",
                digest_body(sub, events, since),
                "subscription digest email",
            )
            mark_digest_checked(conn, sub, "sent" if sent else "failed", None if sent else "SMTP send returned false")
            if sent:
                sent_count += 1
        except Exception as exc:
            mark_digest_checked(conn, sub, "failed", str(exc))
    return sent_count


def send_twilio_sms_to(recipients: List[str], payload: Dict[str, Any], label: str = "Twilio SMS") -> bool:
    if not recipients:
        return False
    if not TWILIO_ACCOUNT_SID or not TWILIO_AUTH_TOKEN or not TWILIO_FROM_NUMBER:
        print("[alerts] Twilio not configured - set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER.")
        return False
    url = f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_ACCOUNT_SID}/Messages.json"
    sent = 0
    for to_number in recipients:
        try:
            resp = requests.post(
                url,
                data={"From": TWILIO_FROM_NUMBER, "To": to_number, "Body": alert_sms_body(payload)},
                auth=(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN),
                timeout=10,
            )
            resp.raise_for_status()
            sent += 1
        except Exception as exc:
            print(f"[alerts] {label} failed for {to_number}: {exc}")
    if sent:
        print(f"[alerts] {label} sent to {sent} recipient(s)")
    return sent > 0


def should_fire_global_alert(conn, v1_id: str, best_mag: float, prev_best_mag: Optional[float]) -> bool:
    if best_mag < ALERT_MAG_THRESHOLD:
        return False
    if prev_best_mag is not None and float(prev_best_mag) >= ALERT_MAG_THRESHOLD:
        return False
    return not alert_already_fired(conn, v1_id, ALERT_MAG_THRESHOLD)


def trigger_alert_if_needed(conn, v1_id: str, prev_best_mag: Optional[float]) -> None:
    state = fetch_cluster(conn, v1_id)
    if not state:
        return
    best_mag = state.get("best_mag")
    if best_mag is None:
        return
    best_mag_float = float(best_mag)
    payload = {
        "v1_id": v1_id,
        "time_utc": state.get("time_utc").isoformat().replace("+00:00", "Z") if state.get("time_utc") else None,
        "lat": state.get("latitude"),
        "lon": state.get("longitude"),
        "best_mag": state.get("best_mag"),
        "best_depth_km": state.get("best_depth_km"),
        "place": state.get("place"),
        "canonical_src_event_id": state.get("canonical_src_event_id"),
    }
    matching_subscriptions = load_matching_subscriptions(conn, payload)

    if should_fire_global_alert(conn, v1_id, best_mag_float, prev_best_mag) and reserve_global_alert(
        conn,
        v1_id,
        ALERT_MAG_THRESHOLD,
        payload.get("canonical_src_event_id"),
    ):
        legacy_email_recipients = filter_legacy_recipients(
            split_recipients(ALERT_EMAIL_TO),
            [sub.get("email") for sub in matching_subscriptions if sub.get("email_enabled")],
            "email",
        )
        legacy_sms_recipients = filter_legacy_recipients(
            split_recipients(ALERT_SMS_TO),
            [sub.get("sms_gateway") for sub in matching_subscriptions if sub.get("sms_enabled")],
            "SMS gateway",
        )
        legacy_twilio_recipients = filter_legacy_recipients(
            split_recipients(TWILIO_TO_NUMBERS),
            [sub.get("phone_e164") for sub in matching_subscriptions if sub.get("sms_enabled")],
            "Twilio SMS",
        )
        send_webhook(payload)
        send_alert_email(payload, legacy_email_recipients)
        send_alert_sms(payload, legacy_sms_recipients)
        send_twilio_sms(payload, legacy_twilio_recipients)
        print(f"[alerts] fired threshold={ALERT_MAG_THRESHOLD} for v1_id={v1_id} mag={best_mag}")

    for sub in matching_subscriptions:
        send_subscription_alert(conn, sub, payload)


def ensure_worker_runs_table(conn) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS worker_runs (
                id BIGSERIAL PRIMARY KEY,
                started_at TIMESTAMPTZ NOT NULL,
                finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                status TEXT NOT NULL,
                fetched_count INT NOT NULL DEFAULT 0,
                raw_inserted_count INT NOT NULL DEFAULT 0,
                normalized_inserted_count INT NOT NULL DEFAULT 0,
                skipped_count INT NOT NULL DEFAULT 0,
                latest_event_time TIMESTAMPTZ,
                latest_last_updated TIMESTAMPTZ,
                error_message TEXT
            )
            """
        )
        cur.execute("ALTER TABLE worker_runs ADD COLUMN IF NOT EXISTS latest_event_time TIMESTAMPTZ")
        cur.execute("ALTER TABLE worker_runs ADD COLUMN IF NOT EXISTS latest_last_updated TIMESTAMPTZ")
        cur.execute("ALTER TABLE worker_runs ADD COLUMN IF NOT EXISTS error_message TEXT")
        cur.execute(
            """
            DO $$
            BEGIN
              IF to_regclass('public.alerts_fired') IS NOT NULL THEN
                ALTER TABLE alerts_fired
                  ADD COLUMN IF NOT EXISTS canonical_src_event_id TEXT;
                UPDATE alerts_fired fired
                SET canonical_src_event_id = cluster.canonical_src_event_id
                FROM earthquake_clusters_v1 cluster
                WHERE fired.v1_id = cluster.v1_id
                  AND fired.canonical_src_event_id IS NULL;
                DELETE FROM alerts_fired a
                USING alerts_fired b
                WHERE a.ctid < b.ctid
                  AND a.canonical_src_event_id IS NOT NULL
                  AND a.canonical_src_event_id = b.canonical_src_event_id
                  AND a.threshold = b.threshold;
                CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_fired_source
                  ON alerts_fired (canonical_src_event_id, threshold)
                  WHERE canonical_src_event_id IS NOT NULL;
              END IF;
              IF to_regclass('public.subscription_alerts_sent') IS NOT NULL THEN
                ALTER TABLE subscription_alerts_sent
                  ADD COLUMN IF NOT EXISTS canonical_src_event_id TEXT;
                UPDATE subscription_alerts_sent sent
                SET canonical_src_event_id = cluster.canonical_src_event_id
                FROM earthquake_clusters_v1 cluster
                WHERE sent.v1_id = cluster.v1_id
                  AND sent.canonical_src_event_id IS NULL;
                DELETE FROM subscription_alerts_sent a
                USING subscription_alerts_sent b
                WHERE a.ctid < b.ctid
                  AND a.subscription_id = b.subscription_id
                  AND a.canonical_src_event_id IS NOT NULL
                  AND a.canonical_src_event_id = b.canonical_src_event_id
                  AND a.threshold = b.threshold;
                CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_alerts_sent_source
                  ON subscription_alerts_sent (subscription_id, canonical_src_event_id, threshold)
                  WHERE canonical_src_event_id IS NOT NULL;
              END IF;
            END $$;
            """
        )
    conn.commit()


def record_worker_run(conn, stats: Dict[str, Any]) -> None:
    ensure_worker_runs_table(conn)
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO worker_runs (
                started_at, finished_at, status, fetched_count, raw_inserted_count,
                normalized_inserted_count, skipped_count, latest_event_time,
                latest_last_updated, error_message
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                stats.get("started_at"),
                stats.get("finished_at"),
                stats.get("status"),
                stats.get("fetched_count", 0),
                stats.get("raw_inserted_count", 0),
                stats.get("normalized_inserted_count", 0),
                stats.get("skipped_count", 0),
                stats.get("latest_event_time"),
                stats.get("latest_last_updated"),
                stats.get("error_message"),
            ),
        )
    conn.commit()


def find_unclustered_v0_ids(
    conn,
    since: Optional[dt.datetime] = None,
    before: Optional[dt.datetime] = None,
    limit: Optional[int] = None,
) -> List[int]:
    """Reports stored in earthquakes_v0 that no v1 cluster owns yet.

    upsert_feature commits each report on its own, but clustering happens at the
    end of a run. A run killed in between leaves reports that later runs skip as
    already seen, so they never reach the catalog unless something sweeps them up.
    """
    clauses = ["m.v0_id IS NULL"]
    params: List[Any] = []
    if since is not None:
        clauses.append("e.time_utc >= %s")
        params.append(since)
    if before is not None:
        clauses.append("e.time_utc < %s")
        params.append(before)
    sql = f"""
        SELECT e.v0_id
        FROM earthquakes_v0 e
        LEFT JOIN v1_membership m ON m.v0_id = e.v0_id
        WHERE {' AND '.join(clauses)}
        ORDER BY e.time_utc DESC
    """
    if limit is not None:
        sql += " LIMIT %s"
        params.append(limit)
    with conn.cursor() as cur:
        cur.execute(sql, params)
        return [row["v0_id"] for row in cur.fetchall()]


def update_v1_clusters(conn, v0_ids: List[int], send_alerts: bool = True) -> None:
    for v0_id in v0_ids:
        ev = load_event(conn, v0_id)
        if ev is None:
            continue
        prev_best_mag: Optional[float] = None
        match_v1: Optional[str] = find_existing_cluster_for_source(conn, ev)
        if match_v1 is None:
            candidates = find_candidate_clusters(conn, ev)
            for cand in candidates:
                match_type = classify_match(ev, cand)
                if match_type == "strict":
                    match_v1 = cand["v1_id"]
                    break
                if match_type == "relaxed" and match_v1 is None:
                    match_v1 = cand["v1_id"]
        if match_v1 is None:
            match_v1 = create_cluster(conn, ev)
        else:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT best_mag FROM earthquake_clusters_v1 WHERE v1_id = %s",
                    (match_v1,),
                )
                row = cur.fetchone()
                prev_best_mag = row["best_mag"] if row else None
        attach_membership(conn, v0_id, match_v1)
        recompute_cluster(conn, match_v1)
        if send_alerts:
            trigger_alert_if_needed(conn, match_v1, prev_best_mag)


def ingest_once() -> None:
    load_dotenv()
    started_at = dt.datetime.now(tz=dt.timezone.utc)
    backfill_hours = int(os.getenv("WORKER_LOOKBACK_HOURS", "48"))
    now = dt.datetime.now(tz=dt.timezone.utc)
    start = now - dt.timedelta(hours=backfill_hours)
    raw_inserted = 0
    norm_inserted = 0
    skipped = 0
    fetched = 0
    latest_event_time = None
    latest_last_updated = None
    try:
        features = fetch(start, now)
        fetched = len(features)
        new_v0_ids: List[int] = []
        with get_conn() as conn:
            ensure_worker_runs_table(conn)
            for feat in features:
                ev = normalize_feature(feat)
                if ev is None:
                    skipped += 1
                    continue
                latest_event_time = max(latest_event_time or ev["time_utc"], ev["time_utc"])
                if ev.get("updated_src"):
                    latest_last_updated = max(latest_last_updated or ev["updated_src"], ev["updated_src"])
                inserted_raw, inserted_norm, v0_id = upsert_feature(conn, ev)
                if inserted_raw:
                    raw_inserted += 1
                if inserted_norm:
                    norm_inserted += 1
                    if v0_id is not None:
                        new_v0_ids.append(v0_id)
                if not inserted_raw and not inserted_norm:
                    skipped += 1
            # Cluster this run's reports plus any in the window a killed run left behind.
            pending = sorted(set(new_v0_ids) | set(find_unclustered_v0_ids(conn, since=start)))
            if pending:
                update_v1_clusters(conn, pending)
            # Older leftovers go into the catalog quietly; alerting on them now would be old news.
            backfill = find_unclustered_v0_ids(conn, before=start, limit=ORPHAN_BACKFILL_LIMIT)
            if backfill:
                update_v1_clusters(conn, backfill, send_alerts=False)
            digests_sent = send_due_digests(conn)
            record_worker_run(conn, {
                "started_at": started_at,
                "finished_at": dt.datetime.now(tz=dt.timezone.utc),
                "status": "success",
                "fetched_count": fetched,
                "raw_inserted_count": raw_inserted,
                "normalized_inserted_count": norm_inserted,
                "skipped_count": skipped,
                "latest_event_time": latest_event_time,
                "latest_last_updated": latest_last_updated,
            })
        print(
            f"[USGS ingest] window={start.isoformat()}->{now.isoformat()} "
            f"fetched={fetched} inserted_raw={raw_inserted} inserted_norm={norm_inserted} "
            f"skipped={skipped} clustered={len(pending)} backfilled={len(backfill)} "
            f"digests_sent={digests_sent} "
            f"latest_event={latest_event_time} latest_last_updated={latest_last_updated}"
        )
    except Exception as exc:
        try:
            with get_conn() as conn:
                record_worker_run(conn, {
                    "started_at": started_at,
                    "finished_at": dt.datetime.now(tz=dt.timezone.utc),
                    "status": "failed",
                    "fetched_count": fetched,
                    "raw_inserted_count": raw_inserted,
                    "normalized_inserted_count": norm_inserted,
                    "skipped_count": skipped,
                    "latest_event_time": latest_event_time,
                    "latest_last_updated": latest_last_updated,
                    "error_message": str(exc)[:1000],
                })
        except Exception as log_exc:
            print(f"[USGS ingest] failed to record worker status: {log_exc}")
        raise


def main() -> None:
    load_dotenv()
    poll_seconds = int(os.getenv("WORKER_POLL_INTERVAL_SECONDS", "60"))
    while True:
        try:
            ingest_once()
            check_db_storage()
        except Exception as exc:
            import traceback

            traceback.print_exc()
            print(f"[USGS ingest] iteration failed: {exc}")
        time.sleep(max(1, poll_seconds))


if __name__ == "__main__":
    main()
