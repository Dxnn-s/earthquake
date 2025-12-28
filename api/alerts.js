// Vercel serverless API for alerts queries against Supabase Postgres/PostGIS.
// Requires env var DATABASE_URL (use the pooled connection string; set sslmode=require).

const { Pool } = require("pg");

// Reuse pool across invocations (Vercel optimization)
let pool;
function getPool() {
  if (!pool) {
    let connectionString = process.env.DATABASE_URL;
    
    // Remove sslmode parameter from connection string if present
    // We'll handle SSL entirely through Pool's ssl option to avoid conflicts
    if (connectionString) {
      // Remove sslmode=require or sslmode=prefer from connection string
      connectionString = connectionString.replace(/[?&]sslmode=[^&]*/g, '');
      // Clean up any trailing ? or & after removal
      connectionString = connectionString.replace(/[?&]$/, '');
    }
    
    // For Supabase, always use SSL via Pool configuration
    // Setting rejectUnauthorized: false allows connection while still using SSL
    // This handles certificate chain validation issues with Supabase
    const sslConfig = { 
      rejectUnauthorized: false // Allows SSL connection without strict certificate validation
    };
    
    pool = new Pool({
      connectionString: connectionString,
      ssl: sslConfig, // Always use SSL for Supabase connections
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
    
    // Categorize error and provide actionable messages
    let errorType = 'unknown';
    let errorMessage = 'Database query failed';
    let troubleshooting = '';
    
    const errMsg = err.message?.toLowerCase() || '';
    const errCode = err.code || '';
    
    if (errMsg.includes('connection') || errMsg.includes('connect') || errCode === 'ECONNREFUSED' || errCode === 'ETIMEDOUT') {
      errorType = 'connection';
      errorMessage = 'Database connection failed';
      troubleshooting = 'Check that DATABASE_URL is set correctly in Vercel environment variables. Verify the database is accessible and the connection string uses the pooled port (6543 for Supabase).';
    } else if (errMsg.includes('authentication') || errMsg.includes('password') || errCode === '28P01') {
      errorType = 'authentication';
      errorMessage = 'Database authentication failed';
      troubleshooting = 'Check that DATABASE_URL contains correct credentials. Verify username and password in your Supabase connection string.';
    } else if (errMsg.includes('does not exist') || errMsg.includes('relation') || errCode === '42P01') {
      errorType = 'schema';
      errorMessage = 'Database table not found';
      troubleshooting = 'The alerts_fired or earthquake_clusters_v1 table may not exist. Run db/schema.sql in your Supabase SQL editor to create the required tables.';
    } else if (errMsg.includes('permission') || errCode === '42501') {
      errorType = 'permission';
      errorMessage = 'Database permission denied';
      troubleshooting = 'Check that the database user has SELECT permissions on the required tables.';
    } else if (errMsg.includes('certificate') || errMsg.includes('ssl') || errCode === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
      errorType = 'ssl';
      errorMessage = 'SSL certificate validation failed';
      troubleshooting = 'SSL certificate issue. Ensure DATABASE_URL includes ?sslmode=require. For Supabase, use the pooled connection string (port 6543) from Settings → Database → Connection string → Connection pooling.';
    } else {
      errorType = 'query';
      errorMessage = 'Database query failed';
      troubleshooting = 'Check Vercel function logs for detailed error information.';
    }
    
    return res.status(500).json({ 
      error: errorMessage,
      errorType: errorType,
      troubleshooting: troubleshooting,
      message: (process.env.NODE_ENV === 'development' || ['schema', 'extension', 'permission'].includes(errorType)) 
        ? err.message 
        : undefined
    });
  }
};

