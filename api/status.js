const { getPool } = require("../lib/db");

function hoursAgoSql(hours) {
  return `${Number(hours) || 24} hours`;
}

async function tableExists(client, tableName) {
  const { rows } = await client.query("SELECT to_regclass($1) AS table_name", [tableName]);
  return !!rows[0]?.table_name;
}

async function columnExists(client, tableName, columnName) {
  const { rows } = await client.query(
    `
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = $1
        AND column_name = $2
    ) AS exists
    `,
    [tableName, columnName]
  );
  return !!rows[0]?.exists;
}

async function safeQuery(client, sql, params, fallback, label) {
  try {
    return await client.query(sql, params);
  } catch (err) {
    console.warn(`Status ${label} query skipped:`, err.message);
    return { rows: Array.isArray(fallback) ? fallback : [fallback] };
  }
}

module.exports = async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL not configured" });

  let client;
  try {
    client = await getPool().connect();
    const schema = {
      earthquakes: await tableExists(client, "earthquake_clusters_v1"),
      worker_runs: await tableExists(client, "worker_runs"),
      alert_subscriptions: await tableExists(client, "alert_subscriptions"),
      alert_delivery_logs: await tableExists(client, "alert_delivery_logs"),
    };
    schema.alert_subscriptions_paused_at = schema.alert_subscriptions
      ? await columnExists(client, "alert_subscriptions", "paused_at")
      : false;
    schema.worker_runs_latest_last_updated = schema.worker_runs
      ? await columnExists(client, "worker_runs", "latest_last_updated")
      : false;
    schema.alert_delivery_logs_status = schema.alert_delivery_logs
      ? await columnExists(client, "alert_delivery_logs", "status")
      : false;

    const workerRun = schema.worker_runs
      ? await safeQuery(client, `
        SELECT started_at, finished_at, status, fetched_count, raw_inserted_count,
               normalized_inserted_count, skipped_count, latest_event_time,
               ${schema.worker_runs_latest_last_updated ? "latest_last_updated" : "NULL::timestamptz AS latest_last_updated"},
               error_message
        FROM worker_runs
        ORDER BY finished_at DESC
        LIMIT 1
      `, [], [], "worker")
      : { rows: [] };

    const latestEvent = schema.earthquakes
      ? await safeQuery(client, `
        SELECT MAX(time_utc) AS latest_event_time, MAX(last_updated) AS latest_last_updated
        FROM earthquake_clusters_v1
      `, [], [{}], "database")
      : { rows: [] };

    const subs = schema.alert_subscriptions
      ? await safeQuery(client, `
        SELECT COUNT(*)::int AS active_count
        FROM alert_subscriptions
        WHERE confirmed_at IS NOT NULL
          AND unsubscribed_at IS NULL
          ${schema.alert_subscriptions_paused_at ? "AND paused_at IS NULL" : ""}
      `, [], [{ active_count: 0 }], "subscriptions")
      : { rows: [{ active_count: 0 }] };

    const failedDeliveries = schema.alert_delivery_logs && schema.alert_delivery_logs_status
      ? await safeQuery(client, `
        SELECT COUNT(*)::int AS failed_count
        FROM alert_delivery_logs
        WHERE status = 'failed'
          AND created_at > NOW() - $1::interval
      `, [hoursAgoSql(24)], [{ failed_count: 0 }], "delivery")
      : { rows: [{ failed_count: 0 }] };

    return res.status(200).json({
      worker: workerRun.rows[0] || null,
      database: latestEvent.rows[0] || null,
      subscriptions: subs.rows[0] || { active_count: 0 },
      delivery: failedDeliveries.rows[0] || { failed_count: 0 },
      schema,
      generated_at: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Status query error:", err);
    return res.status(500).json({ error: "Failed to load status", message: err.message });
  } finally {
    if (client) client.release();
  }
};
