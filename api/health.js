// Vercel serverless API health check endpoint
// Tests database connectivity without exposing sensitive data

const { Pool } = require("pg");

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
      max: 1,
    });
  }
  return pool;
}

module.exports = async (req, res) => {
  const health = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    database: {
      configured: !!process.env.DATABASE_URL,
      connected: false,
      error: null,
      errorType: null,
    },
  };

  // Check if DATABASE_URL is configured
  if (!process.env.DATABASE_URL) {
    health.status = 'error';
    health.database.error = 'DATABASE_URL environment variable not set';
    health.database.errorType = 'configuration';
    health.troubleshooting = 'Set DATABASE_URL in Vercel project settings (Settings → Environment Variables)';
    return res.status(503).json(health);
  }

  // Test database connection
  try {
    const client = await getPool().connect();
    try {
      // Simple query to test connection
      await client.query('SELECT 1');
      
      // Check if required table exists
      const tableCheck = await client.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_name = 'earthquake_clusters_v1'
        );
      `);
      
      // Check if PostGIS extension is enabled
      const postgisCheck = await client.query(`
        SELECT EXISTS (
          SELECT FROM pg_extension 
          WHERE extname = 'postgis'
        );
      `);
      
      health.database.connected = true;
      health.database.tableExists = tableCheck.rows[0]?.exists || false;
      health.database.postgisEnabled = postgisCheck.rows[0]?.exists || false;
      
      if (!health.database.tableExists) {
        health.status = 'warning';
        health.database.error = 'Required table earthquake_clusters_v1 not found';
        health.database.errorType = 'schema';
        health.troubleshooting = 'Run db/schema.sql in your Supabase SQL editor';
      } else if (!health.database.postgisEnabled) {
        health.status = 'warning';
        health.database.error = 'PostGIS extension not enabled';
        health.database.errorType = 'extension';
        health.troubleshooting = 'Enable PostGIS in Supabase: Database → Extensions → Enable PostGIS';
      }
      
      return res.status(200).json(health);
    } finally {
      client.release();
    }
  } catch (err) {
    health.status = 'error';
    health.database.error = err.message;
    
    const errMsg = err.message?.toLowerCase() || '';
    const errCode = err.code || '';
    
    if (errMsg.includes('connection') || errMsg.includes('connect') || errCode === 'ECONNREFUSED' || errCode === 'ETIMEDOUT') {
      health.database.errorType = 'connection';
      health.troubleshooting = 'Check DATABASE_URL format. Use Supabase pooled connection (port 6543) with ?sslmode=require';
    } else if (errMsg.includes('authentication') || errMsg.includes('password') || errCode === '28P01') {
      health.database.errorType = 'authentication';
      health.troubleshooting = 'Verify database credentials in DATABASE_URL';
    } else if (errMsg.includes('certificate') || errMsg.includes('ssl') || errCode === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
      health.database.errorType = 'ssl';
      health.troubleshooting = 'SSL certificate issue. Ensure DATABASE_URL includes ?sslmode=require. For Supabase, use the pooled connection string (port 6543) which handles SSL properly.';
    } else {
      health.database.errorType = 'unknown';
      health.troubleshooting = 'Check Vercel function logs for details';
    }
    
    return res.status(503).json(health);
  }
};

