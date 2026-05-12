Migrations live here (PostgreSQL 15+ with PostGIS / WGS84).

- `001_init.sql` creates the original V0/V1 earthquake tables and alert bookkeeping.
- `002_enable_rls.sql` enables Row Level Security and public read-only access for canonical earthquake events.
- `003_alert_subscriptions.sql` adds per-subscriber alert rules, delivery logs, rate limits, and worker run status.
- `004_prediction_runs.sql` adds optional stored prediction-run history for model comparison.
- `db/schema.sql` is the full current schema for new installs.
- `scripts/init_postgis.sql` is a tiny helper to enable the PostGIS extension when needed.

Apply with psql (example):
```
psql "$DATABASE_URL" -f scripts/init_postgis.sql
psql "$DATABASE_URL" -f db/schema.sql
```

For incremental migration from an older database, apply numbered migrations in order:
```
psql "$DATABASE_URL" -f db/migrations/001_init.sql
psql "$DATABASE_URL" -f db/migrations/002_enable_rls.sql
psql "$DATABASE_URL" -f db/migrations/003_alert_subscriptions.sql
psql "$DATABASE_URL" -f db/migrations/004_prediction_runs.sql
```
