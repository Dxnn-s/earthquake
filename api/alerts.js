// Vercel serverless API for alerts queries against Supabase Postgres/PostGIS.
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

  const { limit, threshold } = req.query;
  const limitNum = Math.min(parseNumber(limit) || 20, 200);
  const thresholdNum = parseNumber(threshold);

  const conds = [];
  const params = [];

  if (thresholdNum !== undefined) {
    params.push(thresholdNum);
    conds.push(`af.threshold = $${params.length}`);
  }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  params.push(limitNum);

  const sql = `
    SELECT af.v1_id, af.threshold, af.fired_at,
           ec.time_utc, ec.latitude, ec.longitude, ec.best_mag, ec.best_mag_type,
           ec.best_depth_km, ec.place, ec.canonical_src_event_id
    FROM alerts_fired af
    JOIN earthquake_clusters_v1 ec ON ec.v1_id = af.v1_id
    ${where}
    ORDER BY af.fired_at DESC
    LIMIT $${params.length}
  `;

  try {
    const client = await getPool().connect();
    try {
      const { rows } = await client.query(sql, params);
      return res.status(200).json(rows.map((r) => ({
        v1_id: r.v1_id,
        threshold: parseFloat(r.threshold),
        fired_at: r.fired_at ? new Date(r.fired_at).toISOString() : null,
        time_utc: r.time_utc ? new Date(r.time_utc).toISOString() : null,
        latitude: r.latitude,
        longitude: r.longitude,
        best_mag: r.best_mag,
        best_mag_type: r.best_mag_type,
        best_depth_km: r.best_depth_km,
        place: r.place,
        canonical_src_event_id: r.canonical_src_event_id,
      })));
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("Database query error:", err);
    const errorMessage = process.env.NODE_ENV === 'development' 
      ? `Database query failed: ${err.message}` 
      : "Database query failed";
    return res.status(500).json({ 
      error: errorMessage,
      details: process.env.NODE_ENV === 'development' ? err.stack : undefined
    });
  }
};

