-- Postgres/PostGIS schema for V0/V1 (works on Supabase; enable the PostGIS extension first)
CREATE EXTENSION IF NOT EXISTS postgis;

-- Raw payloads for provenance
CREATE TABLE IF NOT EXISTS v0_raw (
    id BIGSERIAL PRIMARY KEY,
    src TEXT NOT NULL,
    src_event_id TEXT NOT NULL,
    updated_src TIMESTAMPTZ,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    payload JSONB NOT NULL,
    UNIQUE (src, src_event_id, updated_src)
);

-- Normalized per-source rows (one per raw record)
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
    geom GEOGRAPHY(POINT, 4326) NOT NULL,
    status TEXT,
    tsunami INT,
    sig INT,
    rms DOUBLE PRECISION,
    gap DOUBLE PRECISION,
    nst INT,
    mmi DOUBLE PRECISION,
    alert TEXT
);
CREATE INDEX IF NOT EXISTS idx_earthquakes_v0_time ON earthquakes_v0(time_utc);
CREATE INDEX IF NOT EXISTS idx_earthquakes_v0_geom ON earthquakes_v0 USING GIST (geom);

-- Canonical deduped events (V1)
CREATE TABLE IF NOT EXISTS earthquake_clusters_v1 (
    v1_id UUID PRIMARY KEY,
    time_utc TIMESTAMPTZ NOT NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    geom GEOGRAPHY(POINT, 4326) NOT NULL,
    best_mag DOUBLE PRECISION,
    best_mag_type TEXT,
    best_depth_km DOUBLE PRECISION,
    place TEXT,
    canonical_src TEXT,
    canonical_src_event_id TEXT,
    sources JSONB,
    first_seen TIMESTAMPTZ,
    last_updated TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_earthquake_clusters_v1_time ON earthquake_clusters_v1(time_utc);
CREATE INDEX IF NOT EXISTS idx_earthquake_clusters_v1_geom ON earthquake_clusters_v1 USING GIST (geom);

-- Mapping from V0 rows to V1 cluster
CREATE TABLE IF NOT EXISTS v1_membership (
    v0_id BIGINT REFERENCES earthquakes_v0(v0_id) ON DELETE CASCADE,
    v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE,
    PRIMARY KEY (v0_id)
);

-- Alert bookkeeping (mag >= threshold broadcasts)
CREATE TABLE IF NOT EXISTS alerts_fired (
    v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE,
    threshold NUMERIC NOT NULL,
    fired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (v1_id, threshold)
);
