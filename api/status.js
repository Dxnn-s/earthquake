const { getPool } = require("./db");

async function ensureWorkerRunsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS worker_runs (
      id BIGSERIAL PRIMARY KEY,
      started_at TIMESTAMPTZ NOT NULL,
      finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status TEXT NOT NULL,
      fetched_count INT NOT NULL DEFAULT 0,
      raw_inserted_count INT NOT NULL DEFAULT 0,
      normalized_inserted_count INT NOT NULL DEFAULT 0,
      skipped_count INT NOT NULL DEFAULT 0,
      latest_event_time TIMESTAMPTZ,
      latest_last_updated TIMESTAMPTZ,
      error_message TEXT
    )
  `);
}

function hoursAgoSql(hours) {
  return `${Number(hours) || 24} hours`;
}

module.exports = async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL not configured" });

  let client;
  try {
    client = await getPool().connect();
    await ensureWorkerRunsTable(client);
    const [workerRun, latestEvent, subs, failedDeliveries] = await Promise.all([
      client.query(`
        SELECT started_at, finished_at, status, fetched_count, raw_inserted_count,
               normalized_inserted_count, skipped_count, latest_event_time,
               latest_last_updated, error_message
        FROM worker_runs
        ORDER BY finished_at DESC
        LIMIT 1
      `),
      client.query(`
        SELECT MAX(time_utc) AS latest_event_time, MAX(last_updated) AS latest_last_updated
        FROM earthquake_clusters_v1
      `),
      client.query(`
        SELECT COUNT(*)::int AS active_count
        FROM alert_subscriptions
        WHERE confirmed_at IS NOT NULL
          AND unsubscribed_at IS NULL
          AND paused_at IS NULL
      `),
      client.query(`
        SELECT COUNT(*)::int AS failed_count
        FROM alert_delivery_logs
        WHERE status = 'failed'
          AND created_at > NOW() - $1::interval
      `, [hoursAgoSql(24)]),
    ]);
    return res.status(200).json({
      worker: workerRun.rows[0] || null,
      database: latestEvent.rows[0] || null,
      subscriptions: subs.rows[0] || { active_count: 0 },
      delivery: failedDeliveries.rows[0] || { failed_count: 0 },
      generated_at: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Status query error:", err);
    return res.status(500).json({ error: "Failed to load status", message: err.message });
  } finally {
    if (client) client.release();
  }
};
