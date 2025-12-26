-- Inserts a dummy V0/V1 row with a geography point to verify the schema.
-- Assumes the schema has already been created.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

WITH raw AS (
    INSERT INTO v0_raw (src, src_event_id, updated_src, payload)
    VALUES ('USGS', 'demo-1', NOW(), '{"demo":true}')
    ON CONFLICT (src, src_event_id, updated_src) DO UPDATE SET payload = EXCLUDED.payload
    RETURNING id
)
, v0 AS (
    INSERT INTO earthquakes_v0 (
        v0_id, src, src_event_id, time_utc, updated_src, latitude, longitude,
        depth_km, mag, mag_type, place, status, geom
    )
    SELECT
        id,
        'USGS',
        'demo-1',
        NOW(),
        NOW(),
        37.7749,
        -122.4194,
        10.0,
        3.5,
        'mw',
        'San Francisco demo',
        'reviewed',
        ST_SetSRID(ST_MakePoint(-122.4194, 37.7749), 4326)::geography
    FROM raw
    ON CONFLICT (v0_id) DO NOTHING
    RETURNING v0_id
)
INSERT INTO earthquake_clusters_v1 (
    v1_id, time_utc, latitude, longitude, best_depth_km, best_mag, best_mag_type, place,
    canonical_src, canonical_src_event_id, sources, first_seen, last_updated, geom
)
SELECT
    gen_random_uuid(),
    NOW(),
    37.7749,
    -122.4194,
    10.0,
    3.5,
    'mw',
    'San Francisco demo',
    'USGS',
    'demo-1',
    '[{"src":"USGS","src_event_id":"demo-1"}]'::jsonb,
    NOW(),
    NOW(),
    ST_SetSRID(ST_MakePoint(-122.4194, 37.7749), 4326)::geography
ON CONFLICT DO NOTHING;
