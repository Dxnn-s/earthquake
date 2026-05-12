-- Per-recipient alert subscriptions (no-login first version).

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
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL OR sms_gateway IS NOT NULL)
);

ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS manage_token TEXT UNIQUE;
ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_confirmed
    ON alert_subscriptions (confirmed_at)
    WHERE confirmed_at IS NOT NULL AND unsubscribed_at IS NULL AND paused_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_min_mag ON alert_subscriptions (min_mag);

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
CREATE INDEX IF NOT EXISTS idx_worker_runs_finished
    ON worker_runs (finished_at DESC);

ALTER TABLE alert_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_alerts_sent ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_delivery_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_runs ENABLE ROW LEVEL SECURITY;
