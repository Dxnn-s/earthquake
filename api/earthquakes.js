// Vercel serverless API for V1 queries against Supabase Postgres/PostGIS.
// Requires env var DATABASE_URL (use the pooled connection string; set sslmode=require).

const { Pool } = require("pg");

// Reuse pool across invocations (Vercel optimization)
let pool;
function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 3,
    });
  }
  return pool;
}

function parseNumber(val) {
  if (val === undefined) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

module.exports = async (req, res) => {
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ error: "DATABASE_URL not configured" });
  }

  const { start, end, minmag, maxmag, lat, lon, radius_km, limit, format } = req.query;

  const conds = [];
  const params = [];

  if (start) {
    params.push(start);
    conds.push(`time_utc >= $${params.length}`);
  }
  if (end) {
    params.push(end);
    conds.push(`time_utc <= $${params.length}`);
  }
  const minMagNum = parseNumber(minmag);
  if (minMagNum !== undefined) {
    params.push(minMagNum);
    conds.push(`best_mag >= $${params.length}`);
  }
  const maxMagNum = parseNumber(maxmag);
  if (maxMagNum !== undefined) {
    params.push(maxMagNum);
    conds.push(`best_mag <= $${params.length}`);
  }
  const latNum = parseNumber(lat);
  const lonNum = parseNumber(lon);
  const radiusNum = parseNumber(radius_km);
  if (latNum !== undefined && lonNum !== undefined && radiusNum !== undefined) {
    params.push(lonNum, latNum, radiusNum * 1000);
    conds.push(
      `ST_DWithin(geom, ST_SetSRID(ST_MakePoint($${params.length - 2}, $${params.length - 1}), 4326)::geography, $${params.length})`
    );
  }

  const limitNum = Math.min(parseNumber(limit) || 200, 2000);
  params.push(limitNum);

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const sql = `
    SELECT v1_id, time_utc, latitude, longitude, best_mag, best_mag_type, best_depth_km, place,
           canonical_src, canonical_src_event_id, sources, first_seen, last_updated
    FROM earthquake_clusters_v1
    ${where}
    ORDER BY time_utc DESC
    LIMIT $${params.length}
  `;

  try {
    const client = await getPool().connect();
    try {
      const { rows } = await client.query(sql, params);
      if (format === "geojson") {
        return res.status(200).json({
          type: "FeatureCollection",
          features: rows.map((r) => ({
            type: "Feature",
            id: r.v1_id,
            geometry: {
              type: "Point",
              coordinates: [r.longitude, r.latitude],
            },
            properties: {
              time_utc: r.time_utc,
              best_mag: r.best_mag,
              best_mag_type: r.best_mag_type,
              best_depth_km: r.best_depth_km,
              place: r.place,
              canonical_src: r.canonical_src,
              canonical_src_event_id: r.canonical_src_event_id,
              sources: r.sources,
              first_seen: r.first_seen,
              last_updated: r.last_updated,
            },
          })),
        });
      }
      return res.status(200).json({ data: rows, count: rows.length });
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("Database query error:", err);
    // Return more detailed error in development, generic in production
    const errorMessage = process.env.NODE_ENV === 'development' 
      ? `Database query failed: ${err.message}` 
      : "Database query failed";
    return res.status(500).json({ 
      error: errorMessage,
      details: process.env.NODE_ENV === 'development' ? err.stack : undefined
    });
  }
};
