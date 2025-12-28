# GUIEP Earthquake Database - Requirements Verification

## Project Overview
GUIEP Earthquake Database - Real-time earthquake data aggregation and analysis system.

## Requirements Status

### 1. Data Sources

#### ✅ USGS (Primary - Complete)
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - `worker/usgs_client.py` - Fetches from USGS FDSN API
  - `worker/main.py` - Continuous polling every 60 seconds
  - `pipeline/ingest_usgs.py` - One-time ingestion script
  - Real-time updates with 48-hour lookback window
- **Location**: `worker/usgs_client.py`, `worker/main.py`, `pipeline/ingest_usgs.py`

#### ⏳ EMSC, IRIS, CENC (Future)
- **Status**: ⏳ Not Yet Implemented
- **Planned**: To be added after USGS is fully operational
- **Note**: Architecture supports multiple sources via `src` field in schema

#### ⏳ Main Countries: Japan, Chile, Turkey (Future)
- **Status**: ⏳ Not Yet Implemented
- **Planned**: Regional filtering and data sources
- **Note**: Can be filtered via API queries (lat/lon/radius)

#### ⏳ InSAR (Future)
- **Status**: ⏳ Not Yet Implemented
- **Planned**: Advanced data source integration

### 2. Data Schema

#### ✅ Format: GeoJSON and CSV
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - API returns GeoJSON (`format=geojson`) or JSON (`format=json`)
  - CSV export available (`format=csv`)
  - `api/earthquakes.js` - GeoJSON/JSON support
  - `api/main.py` - CSV export functionality
- **Location**: `api/earthquakes.js`, `api/main.py`

#### ✅ Follow USGS Schema
- **Status**: ✅ Implemented
- **Fields**: time_utc, latitude, longitude, best_mag, best_mag_type, best_depth_km, place, etc.
- **Location**: `db/schema.sql`

#### ✅ Coordinate System: WGS84
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - PostGIS GEOGRAPHY type with SRID 4326 (WGS84)
  - All coordinates stored as WGS84
- **Location**: `db/schema.sql` - `geom GEOGRAPHY(POINT, 4326)`

#### ✅ Time Standard: UTC
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - All times stored as UTC (TIMESTAMPTZ)
  - Format: ISO 8601 (`yyyy-mm-ddThh:mm:ss.###Z`)
  - API supports UTC offset for user-friendly display (`utc_offset` parameter)
- **Location**: 
  - Database: `time_utc TIMESTAMPTZ`
  - API: `api/earthquakes.js`, `api/main.py`
  - Format handling: `api/main.py` - `isoformat_z()` function

### 3. Data Versions

#### ✅ Version 0 (V0) - Raw Collection
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - `v0_raw` table - Raw JSONB payloads
  - `earthquakes_v0` table - Normalized per-source rows
  - Stores all data from all sources without deduplication
- **Location**: `db/schema.sql` - `v0_raw`, `earthquakes_v0` tables

#### ✅ Version 1 (V1) - Deduplicated
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - `earthquake_clusters_v1` table - Deduplicated clusters
  - Deduplication rules:
    - Strict: 5s time window, 15km distance
    - Relaxed: 60s time window, 25km distance, 0.3 magnitude difference
  - Best magnitude and depth selected from cluster
  - Real-time V1 updates when V0 changes
- **Location**: 
  - Schema: `db/schema.sql` - `earthquake_clusters_v1`
  - Logic: `worker/main.py` - `update_v1_clusters()`, `classify_match()`

#### ⏳ Version 2.x (Research Queries)
- **Status**: ⏳ Not Yet Implemented
- **Planned**: Custom research-specific data views
- **Note**: Can be implemented as database views or materialized tables

### 4. Workflow

#### ✅ a. Create GUIEP Database
- **Status**: ✅ Complete
- **Implementation**:
  - Postgres 15 + PostGIS
  - Schema defined in `db/schema.sql`
  - Supports Supabase (cloud) and local Docker
- **Location**: `db/schema.sql`, `docker-compose.yml`

#### ✅ b. Capture Data: Grab from USGS
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - `worker/usgs_client.py` - USGS FDSN API client
  - `pipeline/ingest_usgs.py` - Batch ingestion
  - Fetches GeoJSON from USGS API
- **Location**: `worker/usgs_client.py`, `pipeline/ingest_usgs.py`

#### ✅ c. Real-time Update by Minutes
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - Worker polls every 60 seconds (configurable)
  - 48-hour lookback window to catch updates
  - Updates V0 when USGS data changes
  - Automatically triggers V1 updates
- **Location**: 
  - `worker/main.py` - `ingest_once()`, `main()` loop
  - Configurable via `WORKER_POLL_INTERVAL_SECONDS` and `WORKER_LOOKBACK_HOURS`
  - Remote deployment: `.github/workflows/ingest.yml` (every 5 min), `render.yaml` (every 60s)

#### ✅ d. Generate V1 and Real-time Updates
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - V1 clusters updated immediately after V0 changes
  - `update_v1_clusters()` function handles deduplication
  - Best magnitude/depth selected from cluster members
- **Location**: `worker/main.py` - `update_v1_clusters()`, `recompute_cluster()`

#### ✅ e. Broadcast for Mag > 5.5
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - `alerts_fired` table tracks alerts
  - `trigger_alert_if_needed()` checks magnitude threshold
  - Configurable via `ALERT_MAG_THRESHOLD` (default 5.5)
  - Webhook support via `ALERT_WEBHOOK_URL`
  - Browser notifications in frontend
- **Location**: 
  - Database: `db/schema.sql` - `alerts_fired` table
  - Backend: `worker/main.py` - `trigger_alert_if_needed()`
  - Frontend: `assets/app.js` - Alert system
  - API: `api/alerts.js` - Historical alerts endpoint

#### ✅ f. Inquiry Tools on V1

##### ✅ PostGIS for Geo Radius
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - `ST_DWithin()` for radius queries
  - API supports `lat`, `lon`, `radius_km` parameters
- **Location**: `api/earthquakes.js` - Geographic filtering

##### ✅ Data Partitioning Tools
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - **Magnitude**: `minmag`, `maxmag` parameters
  - **Time**: `start`, `end` parameters (ISO 8601)
  - **Lat/Lon/Radius**: Geographic filtering
  - **Free circle**: Radius-based queries
- **Location**: `api/earthquakes.js` - Query parameters

##### ⏳ Region/Country Selection
- **Status**: ⏳ Partial (via place field filtering)
- **Implementation**: Can filter by place name, but no structured region/country table yet
- **Future**: Add region/country lookup table

#### ✅ g. Visualization: www.guiep.org Dashboard
- **Status**: ✅ Fully Implemented
- **Implementation**:
  - Main dashboard: `index.html` with Chart.js
  - Magnitude and depth over time charts
  - Real-time data from API
  - Region filtering
  - Testing interface with query visualization
- **Location**: `index.html`, `assets/app.js`, `assets/style.css`

### 5. API of V1

#### ✅ Endpoints
- **Status**: ✅ Fully Implemented
- **Endpoints**:
  - `GET /api/earthquakes` - Query V1 data (Vercel)
  - `GET /v1/earthquakes` - Query V1 data (FastAPI)
  - `GET /v1/nearby` - Geographic radius search
  - `GET /api/alerts` - Historical alerts (Vercel)
  - `GET /v1/alerts` - Historical alerts (FastAPI)
  - `GET /api/health` - Database health check
- **Formats**: JSON, GeoJSON, CSV
- **Location**: `api/earthquakes.js`, `api/alerts.js`, `api/health.js`, `api/main.py`

#### ✅ Query Parameters
- **Status**: ✅ Fully Implemented
- **Parameters**:
  - `start`, `end` - Time range (ISO 8601 UTC)
  - `minmag`, `maxmag` - Magnitude filtering
  - `lat`, `lon`, `radius_km` - Geographic filtering
  - `limit` - Result limit (max 2000)
  - `format` - json, geojson, csv
  - `utc_offset` - User-friendly time display
- **Location**: `api/earthquakes.js`

## Summary

### ✅ Complete (Ready for Production)
- USGS data source integration
- V0/V1 data schema and deduplication
- Real-time updates (60s polling)
- Alert system (mag > 5.5)
- PostGIS geographic queries
- API endpoints (JSON/GeoJSON/CSV)
- Dashboard visualization
- Historical alerts viewing
- Query result visualization

### ⏳ Future Enhancements
- Additional data sources (EMSC, IRIS, CENC, InSAR)
- Region/Country structured filtering
- Version 2.x research views
- Enhanced country-specific data sources

## Deployment Status

- ✅ **Database**: Supabase (cloud) + Local Docker option
- ✅ **API**: Vercel (serverless) + FastAPI (local/container)
- ✅ **Worker**: GitHub Actions (scheduled) + Render (continuous)
- ✅ **Frontend**: Vercel-hosted website

## Testing

- ✅ Database connectivity verified
- ✅ API endpoints tested
- ✅ Data ingestion working
- ✅ Alert system functional
- ✅ Visualization displaying data correctly

