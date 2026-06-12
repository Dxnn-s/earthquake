-- 005_polygon_alerts.sql
-- Add polygon / bounding-box / worldwide alert regions to alert_subscriptions.
-- Backwards-compatible: existing circle subscribers keep using latitude / longitude
-- / radius_km untouched. Worldwide subs already had all three NULL.
--
-- region_mode:
--   'worldwide' - no spatial filter (matches the historical NULL case)
--   'circle'    - keeps using lat / lon / radius_km columns (legacy path)
--   'bbox'      - region_geom holds a rectangle as a polygon
--   'polygon'   - region_geom holds an arbitrary polygon
--
-- region_geom is GEOGRAPHY for great-circle correctness, matches earthquake_clusters_v1.geom.
-- Idempotent; re-running is a no-op.

ALTER TABLE alert_subscriptions
    ADD COLUMN IF NOT EXISTS region_mode TEXT;

ALTER TABLE alert_subscriptions
    ADD COLUMN IF NOT EXISTS region_geom GEOGRAPHY(POLYGON, 4326);

-- Backfill region_mode from the existing (latitude, longitude, radius_km) triple.
UPDATE alert_subscriptions
SET region_mode = CASE
    WHEN latitude IS NOT NULL AND longitude IS NOT NULL AND radius_km IS NOT NULL THEN 'circle'
    ELSE 'worldwide'
END
WHERE region_mode IS NULL;

-- Enforce vocabulary. Drop and recreate so this migration stays idempotent.
ALTER TABLE alert_subscriptions DROP CONSTRAINT IF EXISTS chk_alert_sub_region_mode;
ALTER TABLE alert_subscriptions
    ADD CONSTRAINT chk_alert_sub_region_mode
    CHECK (region_mode IN ('worldwide', 'circle', 'bbox', 'polygon'));

-- A row claiming bbox/polygon must actually have a geometry; circle keeps the
-- legacy columns; worldwide must have neither.
ALTER TABLE alert_subscriptions DROP CONSTRAINT IF EXISTS chk_alert_sub_region_payload;
ALTER TABLE alert_subscriptions
    ADD CONSTRAINT chk_alert_sub_region_payload
    CHECK (
        (region_mode = 'worldwide' AND region_geom IS NULL
            AND latitude IS NULL AND longitude IS NULL AND radius_km IS NULL)
     OR (region_mode = 'circle'    AND region_geom IS NULL
            AND latitude IS NOT NULL AND longitude IS NOT NULL AND radius_km IS NOT NULL)
     OR (region_mode IN ('bbox', 'polygon') AND region_geom IS NOT NULL)
    );

-- Default new rows to worldwide so inserts that forget the column behave sanely.
ALTER TABLE alert_subscriptions ALTER COLUMN region_mode SET DEFAULT 'worldwide';
ALTER TABLE alert_subscriptions ALTER COLUMN region_mode SET NOT NULL;

-- GIST index for ST_Intersects lookups against incoming event points.
CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_region_geom
    ON alert_subscriptions USING GIST (region_geom)
    WHERE region_geom IS NOT NULL;
