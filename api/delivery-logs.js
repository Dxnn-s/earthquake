const { getPool } = require("../lib/db");

function parseLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 50;
  return Math.min(Math.floor(n), 200);
}

async function ensureDeliveryLogSchema(client) {
  const { rows } = await client.query(`
    SELECT
      to_regclass('alert_subscriptions') AS subscriptions_table,
      to_regclass('earthquake_clusters_v1') AS earthquakes_table
  `);
  if (!rows[0]?.subscriptions_table || !rows[0]?.earthquakes_table) {
    const err = new Error("Required subscription or earthquake tables are missing");
    err.code = "MISSING_REQUIRED_TABLES";
    throw err;
  }
  await client.query(`
    CREATE TABLE IF NOT EXISTS alert_delivery_logs (
      id BIGSERIAL PRIMARY KEY,
      subscription_id UUID REFERENCES alert_subscriptions(id) ON DELETE SET NULL,
      v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE SET NULL,
      event_label TEXT,
      channel TEXT NOT NULL,
      status TEXT NOT NULL,
      recipient_hint TEXT,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_alert_delivery_logs_created
    ON alert_delivery_logs (created_at DESC)
  `);
}

module.exports = async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL not configured" });

  const limit = parseLimit(req.query.limit);
  let client;
  try {
    client = await getPool().connect();
    await ensureDeliveryLogSchema(client);
    const { rows } = await client.query(
      `
      SELECT id, subscription_id, v1_id, event_label, channel, status,
             recipient_hint, error_message, created_at
      FROM alert_delivery_logs
      ORDER BY created_at DESC
      LIMIT $1
      `,
      [limit]
    );
    return res.status(200).json({ data: rows, count: rows.length });
  } catch (err) {
    console.error("Delivery logs query error:", err);
    if (err.code === "MISSING_REQUIRED_TABLES" || err.code === "42P01") {
      return res.status(200).json({
        data: [],
        count: 0,
        setup_required: true,
        message: "Run db/schema.sql or db/migrations/003_alert_subscriptions.sql to enable delivery logs.",
      });
    }
    return res.status(500).json({
      error: "Failed to load delivery logs",
      message: err.message,
    });
  } finally {
    if (client) client.release();
  }
};
