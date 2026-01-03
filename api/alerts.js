// Vercel serverless API to read fired alerts from Supabase/Postgres.
// Requires env var DATABASE_URL (pooled, sslmode=require recommended).

const { Pool } = require("pg");

let pool;
function getPool() {
  if (!pool) {
    let connectionString = process.env.DATABASE_URL;
    if (connectionString) {
      connectionString = connectionString.replace(/[?&]sslmode=[^&]*/g, "").replace(/[?&]$/, "");
    }
    pool = new Pool({
      connectionString,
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

  const maxAgeMs = 14 * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - maxAgeMs;

  const limitNum = Math.min(parseNumber(req.query.limit) || 50, 200);
  const thresholdNum = parseNumber(req.query.threshold);

  const params = [limitNum];
  const conds = [];
  if (thresholdNum !== undefined) {
    params.unshift(thresholdNum);
    conds.push("af.threshold >= $1");
  }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const limitParamIndex = conds.length ? 2 : 1;

  const sql = `
    SELECT af.v1_id, af.threshold, af.fired_at,
           ec.time_utc, ec.latitude, ec.longitude, ec.best_mag, ec.best_mag_type,
           ec.best_depth_km, ec.place, ec.canonical_src_event_id
    FROM alerts_fired af
    JOIN earthquake_clusters_v1 ec ON ec.v1_id = af.v1_id
    ${where}
    ORDER BY af.fired_at DESC
    LIMIT $${limitParamIndex}
  `;

  try {
    const client = await getPool().connect();
    try {
      const { rows } = await client.query(sql, params);
      const filtered = rows.filter((r) => {
        const t = new Date(r.fired_at || r.time_utc || 0).getTime();
        return Number.isFinite(t) && t >= cutoff;
      });
      return res.status(200).json(
        filtered.map((r) => ({
          v1_id: r.v1_id,
          threshold: Number(r.threshold),
          fired_at: r.fired_at,
          time_utc: r.time_utc,
          latitude: r.latitude,
          longitude: r.longitude,
          best_mag: r.best_mag,
          best_mag_type: r.best_mag_type,
          best_depth_km: r.best_depth_km,
          place: r.place,
          canonical_src_event_id: r.canonical_src_event_id,
        }))
      );
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("Alerts query error:", err);
    let errorType = "query";
    let troubleshooting =
      "Check Vercel logs and verify alerts_fired table exists. Ensure DATABASE_URL uses the pooled connection string with sslmode=require.";
    const msg = err.message?.toLowerCase() || "";
    const code = err.code || "";
    if (msg.includes("connection") || code === "ECONNREFUSED" || code === "ETIMEDOUT") {
      errorType = "connection";
      troubleshooting = "Database connection failed. Verify DATABASE_URL (pooled) and network access.";
    } else if (msg.includes("ssl") || msg.includes("certificate") || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE") {
      errorType = "ssl";
      troubleshooting = "Add ?sslmode=require to DATABASE_URL or use the Supabase pooled string (port 6543).";
    } else if (msg.includes("relation") || code === "42P01") {
      errorType = "schema";
      troubleshooting = "alerts_fired or earthquake_clusters_v1 table missing. Run db/schema.sql in your DB.";
    }
    return res.status(500).json({
      error: "Failed to load alerts",
      errorType,
      troubleshooting,
      message: err.message,
    });
  }
};
