-- Postgres/PostGIS schema for V0/V1 (WGS84 / UTC)
CREATE EXTENSION IF NOT EXISTS postgis;

-- Raw payloads for provenance
CREATE TABLE IF NOT EXISTS v0_raw (
    id BIGSERIAL PRIMARY KEY,
    src TEXT NOT NULL DEFAULT 'USGS',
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

-- Canonical deduped events (V1)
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

-- Mapping from V0 rows to V1 cluster
CREATE TABLE IF NOT EXISTS v1_membership (
    v0_id BIGINT PRIMARY KEY REFERENCES earthquakes_v0(v0_id) ON DELETE CASCADE,
    v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE
);

-- Alert bookkeeping (mag >= threshold broadcasts)
CREATE TABLE IF NOT EXISTS alerts_fired (
    v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE,
    canonical_src_event_id TEXT,
    threshold NUMERIC NOT NULL,
    fired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (v1_id, threshold)
);
ALTER TABLE alerts_fired ADD COLUMN IF NOT EXISTS canonical_src_event_id TEXT;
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

-- No-login alert subscriptions
CREATE TABLE IF NOT EXISTS alert_subscriptions (
    id UUID PRIMARY KEY,
    email TEXT,
    phone_e164 TEXT,
    sms_gateway TEXT,
    min_mag NUMERIC NOT NULL DEFAULT 5.5,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    radius_km NUMERIC,
    email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    confirm_token TEXT NOT NULL UNIQUE,
    manage_token TEXT UNIQUE,
    unsubscribe_token TEXT NOT NULL UNIQUE,
    confirmed_at TIMESTAMPTZ,
    paused_at TIMESTAMPTZ,
    unsubscribed_at TIMESTAMPTZ,
    delivery_mode TEXT NOT NULL DEFAULT 'instant',
    last_digest_sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL OR sms_gateway IS NOT NULL)
);
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS phone_e164 TEXT;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS sms_gateway TEXT;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS min_mag NUMERIC NOT NULL DEFAULT 5.5;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS radius_km NUMERIC;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS email_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS sms_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS confirm_token TEXT;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS manage_token TEXT UNIQUE;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS unsubscribe_token TEXT;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS unsubscribed_at TIMESTAMPTZ;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS delivery_mode TEXT NOT NULL DEFAULT 'instant';
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS last_digest_sent_at TIMESTAMPTZ;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- Polygon / bbox alert regions; see 005_polygon_alerts.sql for rationale and constraints.
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS region_mode TEXT DEFAULT 'worldwide';
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS region_geom GEOGRAPHY(POLYGON, 4326);
CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_confirmed
    ON alert_subscriptions (confirmed_at)
    WHERE confirmed_at IS NOT NULL AND unsubscribed_at IS NULL AND paused_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_min_mag ON alert_subscriptions (min_mag);
CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_region_geom
    ON alert_subscriptions USING GIST (region_geom)
    WHERE region_geom IS NOT NULL;

CREATE TABLE IF NOT EXISTS user_accounts (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_sessions (
    id UUID PRIMARY KEY,
    account_id UUID NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_account
    ON user_sessions (account_id, expires_at DESC);

ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES user_accounts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_account
    ON alert_subscriptions (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_alerts_sent (
    subscription_id UUID REFERENCES alert_subscriptions(id) ON DELETE CASCADE,
    v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE,
    canonical_src_event_id TEXT,
    threshold NUMERIC NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (subscription_id, v1_id, threshold)
);
ALTER TABLE subscription_alerts_sent ADD COLUMN IF NOT EXISTS canonical_src_event_id TEXT;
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

CREATE TABLE IF NOT EXISTS alert_delivery_logs (
    id BIGSERIAL PRIMARY KEY,
    subscription_id UUID REFERENCES alert_subscriptions(id) ON DELETE SET NULL,
    v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE SET NULL,
    event_label TEXT,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    recipient_hint TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_alert_delivery_logs_created
    ON alert_delivery_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_alert_delivery_logs_subscription
    ON alert_delivery_logs (subscription_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_rate_limits (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    identifier_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subscription_rate_limits_lookup
    ON subscription_rate_limits (kind, identifier_hash, created_at);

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
);
ALTER TABLE worker_runs ADD COLUMN IF NOT EXISTS latest_event_time TIMESTAMPTZ;
ALTER TABLE worker_runs ADD COLUMN IF NOT EXISTS latest_last_updated TIMESTAMPTZ;
ALTER TABLE worker_runs ADD COLUMN IF NOT EXISTS error_message TEXT;
CREATE INDEX IF NOT EXISTS idx_worker_runs_finished
    ON worker_runs (finished_at DESC);

CREATE TABLE IF NOT EXISTS prediction_runs (
    id BIGSERIAL PRIMARY KEY,
    model_id TEXT NOT NULL,
    model_version TEXT,
    region TEXT NOT NULL DEFAULT 'All',
    horizon_hours INT NOT NULL,
    min_mag NUMERIC NOT NULL DEFAULT 2.5,
    lookback_days INT NOT NULL,
    input_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    prediction JSONB NOT NULL,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_prediction_runs_generated
    ON prediction_runs (generated_at DESC);
CREATE INDEX IF NOT EXISTS idx_prediction_runs_model
    ON prediction_runs (model_id, generated_at DESC);

-- Row Level Security
-- Direct postgres connections (worker, API) run as superuser and bypass RLS.
-- Supabase REST API with anon key is blocked except for SELECT on earthquake_clusters_v1.
ALTER TABLE v0_raw                ENABLE ROW LEVEL SECURITY;
ALTER TABLE earthquakes_v0        ENABLE ROW LEVEL SECURITY;
ALTER TABLE earthquake_clusters_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE v1_membership         ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts_fired          ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_subscriptions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_accounts         ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions         ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_alerts_sent ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_delivery_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE prediction_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anon_select_clusters" ON earthquake_clusters_v1;
CREATE POLICY "anon_select_clusters"
    ON earthquake_clusters_v1
    FOR SELECT
    TO anon
    USING (true);
