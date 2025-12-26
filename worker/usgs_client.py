"""USGS FDSN GeoJSON client."""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List

import requests

USGS_FDSN_URL = "https://earthquake.usgs.gov/fdsnws/event/1/query"


def fetch(start: dt.datetime, end: dt.datetime) -> List[Dict[str, Any]]:
    params = {
        "format": "geojson",
        "starttime": start.strftime("%Y-%m-%dT%H:%M:%S"),
        "endtime": end.strftime("%Y-%m-%dT%H:%M:%S"),
        "orderby": "time-asc",
    }
    resp = requests.get(USGS_FDSN_URL, params=params, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    return data.get("features", []) or []
