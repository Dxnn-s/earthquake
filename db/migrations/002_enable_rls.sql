-- Enable Row Level Security on all tables.
-- The postgres superuser (used by the worker and API via direct connection) bypasses RLS.
-- Anonymous access via Supabase's REST API is blocked except where a policy explicitly permits it.

ALTER TABLE v0_raw                ENABLE ROW LEVEL SECURITY;
ALTER TABLE earthquakes_v0        ENABLE ROW LEVEL SECURITY;
ALTER TABLE earthquake_clusters_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE v1_membership         ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts_fired          ENABLE ROW LEVEL SECURITY;

-- Public read-only access to canonical earthquake events.
-- Internal tables (v0_raw, earthquakes_v0, v1_membership, alerts_fired) have no anon policy
-- and are therefore fully blocked from the public REST API.
DROP POLICY IF EXISTS "anon_select_clusters" ON earthquake_clusters_v1;
CREATE POLICY "anon_select_clusters"
    ON earthquake_clusters_v1
    FOR SELECT
    TO anon
    USING (true);
