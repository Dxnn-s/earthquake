-- Stored prediction run history for baseline and future Professor Gu model adapters.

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

ALTER TABLE prediction_runs ENABLE ROW LEVEL SECURITY;
