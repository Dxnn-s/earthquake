// Vercel serverless API for V1 queries against Supabase Postgres/PostGIS.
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
      troubleshooting = 'The earthquake_clusters_v1 table may not exist. Run db/schema.sql in your Supabase SQL editor to create the required tables.';
    } else if (errMsg.includes('permission') || errCode === '42501') {
      errorType = 'permission';
      errorMessage = 'Database permission denied';
      troubleshooting = 'Check that the database user has SELECT permissions on the earthquake_clusters_v1 table.';
    } else if (errMsg.includes('certificate') || errMsg.includes('ssl') || errCode === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
      errorType = 'ssl';
      errorMessage = 'SSL certificate validation failed';
      troubleshooting = 'SSL certificate issue. Ensure DATABASE_URL includes ?sslmode=require. For Supabase, use the pooled connection string (port 6543) from Settings → Database → Connection string → Connection pooling.';
    } else if (errMsg.includes('extension') || errMsg.includes('postgis')) {
      errorType = 'extension';
      errorMessage = 'PostGIS extension not found';
      troubleshooting = 'Enable the PostGIS extension in your Supabase database: Go to Database → Extensions → Enable PostGIS.';
    } else {
      errorType = 'query';
      errorMessage = 'Database query failed';
      troubleshooting = 'Check Vercel function logs for detailed error information. Verify the database schema matches the expected structure.';
    }
    
    // Return safe error details (no sensitive info)
    return res.status(500).json({ 
      error: errorMessage,
      errorType: errorType,
      troubleshooting: troubleshooting,
      // Only include message in development or if it's a safe error type
      message: (process.env.NODE_ENV === 'development' || ['schema', 'extension', 'permission'].includes(errorType)) 
        ? err.message 
        : undefined
    });
  }
};
