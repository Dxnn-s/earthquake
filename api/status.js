const { getPool } = require("./db");

function hoursAgoSql(hours) {
  return `${Number(hours) || 24} hours`;
}

async function tableExists(client, tableName) {
  const { rows } = await client.query("SELECT to_regclass($1) AS table_name", [tableName]);
  return !!rows[0]?.table_name;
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

    const workerRun = schema.worker_runs
      ? await client.query(`
        SELECT started_at, finished_at, status, fetched_count, raw_inserted_count,
               normalized_inserted_count, skipped_count, latest_event_time,
               latest_last_updated, error_message
        FROM worker_runs
        ORDER BY finished_at DESC
        LIMIT 1
      `)
      : { rows: [] };

    const latestEvent = schema.earthquakes
      ? await client.query(`
        SELECT MAX(time_utc) AS latest_event_time, MAX(last_updated) AS latest_last_updated
        FROM earthquake_clusters_v1
      `)
      : { rows: [] };

    const subs = schema.alert_subscriptions
      ? await client.query(`
        SELECT COUNT(*)::int AS active_count
        FROM alert_subscriptions
        WHERE confirmed_at IS NOT NULL
          AND unsubscribed_at IS NULL
          AND paused_at IS NULL
      `)
      : { rows: [{ active_count: 0 }] };

    const failedDeliveries = schema.alert_delivery_logs
      ? await client.query(`
        SELECT COUNT(*)::int AS failed_count
        FROM alert_delivery_logs
        WHERE status = 'failed'
          AND created_at > NOW() - $1::interval
      `, [hoursAgoSql(24)])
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
