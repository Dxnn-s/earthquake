Migrations live here (PostgreSQL 15+ with PostGIS / WGS84).

- `001_init.sql` mirrors `db/schema.sql` and creates all V0/V1/alerts tables plus indexes.
- `scripts/init_postgis.sql` is a tiny helper to enable the PostGIS extension when needed.

Apply with psql (example):
`psql "$DATABASE_URL" -f db/migrations/001_init.sql`
