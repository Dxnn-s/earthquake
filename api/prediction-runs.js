const { getPool } = require("../lib/db");

function parseLimit(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 1), 100) : 20;
}

async function tableExists(client) {
  const { rows } = await client.query("SELECT to_regclass('prediction_runs') AS table_name");
  return !!rows[0]?.table_name;
}

module.exports = async (req, res) => {
  if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL not configured" });
  let client;
  try {
    client = await getPool().connect();
    if (!(await tableExists(client))) {
      return res.status(200).json({ data: [], count: 0, setup_required: true });
    }

    if (req.method === "GET") {
      const limit = parseLimit(req.query.limit);
      const { rows } = await client.query(
        `
        SELECT id, model_id, model_version, region, horizon_hours, min_mag,
               lookback_days, input_summary, prediction, generated_at
        FROM prediction_runs
        ORDER BY generated_at DESC
        LIMIT $1
        `,
        [limit]
      );
      return res.status(200).json({ data: rows, count: rows.length });
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const prediction = body.prediction || body;
      if (!prediction.model_id || !prediction.predictions) {
        return res.status(400).json({ error: "Prediction payload is required" });
      }
      const { rows } = await client.query(
        `
        INSERT INTO prediction_runs (
          model_id, model_version, region, horizon_hours, min_mag, lookback_days,
          input_summary, prediction, generated_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        RETURNING id, generated_at
        `,
        [
          prediction.model_id,
          prediction.model_version || null,
          prediction.region || "All",
          prediction.horizon_hours || 24,
          prediction.min_magnitude || 2.5,
          prediction.lookback_days || 30,
          prediction.data_window || {},
          prediction,
          prediction.generated_at || new Date().toISOString(),
        ]
      );
      return res.status(201).json({ ok: true, run: rows[0] });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("Prediction runs error:", err);
    return res.status(500).json({ error: "Failed to access prediction runs", message: err.message });
  } finally {
    if (client) client.release();
  }
};
