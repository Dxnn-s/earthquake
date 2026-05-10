const { Pool } = require("pg");

const pools = new Map();

function parseBoolean(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function isLocalHost(hostname) {
  return ["localhost", "127.0.0.1", "::1", "db"].includes(hostname);
}

function defaultRejectUnauthorized(hostname) {
  // Supabase's transaction pooler can present a certificate chain that Vercel's
  // Node runtime does not validate cleanly. Keep SSL on, but relax verification
  // for that known host unless explicitly overridden.
  if (hostname && hostname.endsWith(".pooler.supabase.com")) return false;
  return true;
}

function buildPoolOptions(max = 3) {
  const rawConnectionString = process.env.DATABASE_URL;
  if (!rawConnectionString) {
    return { connectionString: rawConnectionString, max };
  }

  let connectionString = rawConnectionString;
  let sslMode = "";
  let hostname = "";

  try {
    const url = new URL(rawConnectionString);
    sslMode = url.searchParams.get("sslmode") || "";
    url.searchParams.delete("sslmode");
    connectionString = url.toString();
    hostname = url.hostname;
  } catch (_) {
    connectionString = rawConnectionString.replace(/[?&]sslmode=[^&]*/g, "").replace(/[?&]$/, "");
  }

  const envSsl = process.env.DB_SSL;
  const useSsl =
    envSsl !== undefined
      ? parseBoolean(envSsl, true)
      : sslMode
        ? sslMode !== "disable"
        : hostname
          ? !isLocalHost(hostname)
          : true;

  return {
    connectionString,
    max,
    ssl: useSsl
      ? {
          rejectUnauthorized: parseBoolean(
            process.env.DB_SSL_REJECT_UNAUTHORIZED,
            defaultRejectUnauthorized(hostname)
          ),
        }
      : false,
  };
}

function getPool(max = 3) {
  const key = String(max);
  if (!pools.has(key)) {
    pools.set(key, new Pool(buildPoolOptions(max)));
  }
  return pools.get(key);
}

module.exports = { getPool };
