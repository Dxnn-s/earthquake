-- Enable PostGIS (WGS84 geography support)
CREATE EXTENSION IF NOT EXISTS postgis;

-- V0 raw payloads
CREATE TABLE IF NOT EXISTS v0_raw (
    id BIGSERIAL PRIMARY KEY,
    src TEXT NOT NULL DEFAULT 'USGS',
    src_event_id TEXT NOT NULL,
    updated_src TIMESTAMPTZ,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    payload JSONB NOT NULL,
    UNIQUE (src, src_event_id, updated_src)
);

-- V0 normalized rows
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

-- V1 deduped clusters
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

-- V0->V1 membership mapping
CREATE TABLE IF NOT EXISTS v1_membership (
    v0_id BIGINT PRIMARY KEY REFERENCES earthquakes_v0(v0_id) ON DELETE CASCADE,
    v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE
);

-- Alert bookkeeping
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
