const { getPool } = require("./db");

const MODEL_ID = "baseline_rate_poisson_v1";
const MODEL_FAMILY = "rate_forecast";
const MAG_THRESHOLDS = [3, 5, 6];

function parseNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function extractRegion(place) {
  if (!place) return "Unknown";
  let region = String(place).split(",").slice(-1)[0].trim();
  region = region.replace(/\s*region$/i, "");
  return region || "Unknown";
}

function poissonAtLeastOne(lambda) {
  return 1 - Math.exp(-Math.max(0, lambda));
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(Number(value || 0) * factor) / factor;
}

function eventTime(row) {
  const t = new Date(row.time_utc);
  return Number.isNaN(t.getTime()) ? null : t;
}

function eventMagnitude(row) {
  const mag = Number(row.best_mag);
  return Number.isFinite(mag) ? mag : null;
}

function buildPrediction(rows, { region, horizonHours, minMag, lookbackDays }) {
  const now = new Date();
  const events = rows
    .map(row => ({
      ...row,
      time: eventTime(row),
      mag: eventMagnitude(row),
      region: extractRegion(row.place),
    }))
    .filter(row => row.time && row.mag != null && row.mag >= minMag)
    .filter(row => region === "All" || row.region === region)
    .sort((a, b) => a.time - b.time);

  const lookbackHours = lookbackDays * 24;
  const recentStart = new Date(now.getTime() - horizonHours * 60 * 60 * 1000);
  const baselineStart = new Date(now.getTime() - lookbackHours * 60 * 60 * 1000);
  const recentEvents = events.filter(row => row.time >= recentStart);
  const baselineEvents = events.filter(row => row.time >= baselineStart);
  const baselineHours = Math.max(1, lookbackHours);
  const baselineRatePerHour = baselineEvents.length / baselineHours;
  const expectedEvents = baselineRatePerHour * horizonHours;
  const recentRatePerHour = recentEvents.length / Math.max(1, horizonHours);
  const anomalyRatio = baselineRatePerHour > 0 ? recentRatePerHour / baselineRatePerHour : (recentEvents.length ? 3 : 1);
  const strongestRecent = recentEvents.reduce((best, row) => row.mag > (best?.mag ?? -Infinity) ? row : best, null);

  const magnitudeProbabilities = {};
  MAG_THRESHOLDS.forEach(threshold => {
    const thresholdEvents = baselineEvents.filter(row => row.mag >= threshold).length;
    const lambda = (thresholdEvents / baselineHours) * horizonHours;
    magnitudeProbabilities[`prob_m${String(threshold).replace(".", "_")}_plus`] = round(poissonAtLeastOne(lambda), 3);
  });

  const aftershockBoost = strongestRecent && strongestRecent.mag >= 5
    ? clamp((strongestRecent.mag - 4.8) * 8, 0, 18)
    : 0;
  const anomalyBoost = clamp((anomalyRatio - 1) * 16, 0, 32);
  const volumeBoost = clamp(expectedEvents * 2, 0, 25);
  const m5Boost = (magnitudeProbabilities.prob_m5_plus || 0) * 25;
  const riskScore = Math.round(clamp(12 + anomalyBoost + volumeBoost + m5Boost + aftershockBoost, 0, 100));

  const explanations = [];
  explanations.push(`${baselineEvents.length} events matched M${minMag.toFixed(1)}+ over the last ${lookbackDays}d.`);
  explanations.push(`Recent rate is ${round(anomalyRatio, 2)}x the baseline rate for the selected scope.`);
  if (strongestRecent) {
    explanations.push(`Strongest recent event was M${strongestRecent.mag.toFixed(1)} near ${strongestRecent.place || "an unknown location"}.`);
  }
  if (strongestRecent && strongestRecent.mag >= 5) {
    explanations.push("Recent M5+ activity increases the short-term aftershock-style risk score.");
  }
  explanations.push("This is a statistical activity forecast, not an exact earthquake prediction.");

  return {
    model_id: MODEL_ID,
    model_family: MODEL_FAMILY,
    model_version: "1.0.0",
    compatible_model_slot: "professor_gu_equation_adapter",
    region,
    horizon_hours: horizonHours,
    min_magnitude: minMag,
    lookback_days: lookbackDays,
    generated_at: now.toISOString(),
    data_window: {
      started_at: baselineStart.toISOString(),
      ended_at: now.toISOString(),
      event_count: baselineEvents.length,
      recent_event_count: recentEvents.length,
    },
    predictions: {
      expected_events: round(expectedEvents, 2),
      ...magnitudeProbabilities,
      risk_score: riskScore,
      anomaly_ratio: round(anomalyRatio, 2),
      recent_rate_per_day: round(recentRatePerHour * 24, 2),
      baseline_rate_per_day: round(baselineRatePerHour * 24, 2),
    },
    explanation: explanations,
    strongest_recent_event: strongestRecent
      ? {
          v1_id: strongestRecent.v1_id,
          time_utc: strongestRecent.time.toISOString(),
          best_mag: strongestRecent.mag,
          place: strongestRecent.place,
          latitude: strongestRecent.latitude,
          longitude: strongestRecent.longitude,
        }
      : null,
    caveat: "Earthquake systems are not deterministically predictable from this model. Use this for exploratory rate analysis only.",
  };
}

async function recordPredictionRun(client, prediction) {
  const { rows } = await client.query("SELECT to_regclass('prediction_runs') AS table_name");
  if (!rows[0]?.table_name) return;
  await client.query(
    `
    INSERT INTO prediction_runs (
      model_id, model_version, region, horizon_hours, min_mag, lookback_days,
      input_summary, prediction, generated_at
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `,
    [
      prediction.model_id,
      prediction.model_version,
      prediction.region,
      prediction.horizon_hours,
      prediction.min_magnitude,
      prediction.lookback_days,
      prediction.data_window,
      prediction,
      prediction.generated_at,
    ]
  );
}

module.exports = async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL not configured" });

  const horizonHours = clamp(parseNumber(req.query.horizon_hours, 24), 1, 168);
  const lookbackDays = clamp(parseNumber(req.query.lookback_days, 30), 2, 365);
  const minMag = clamp(parseNumber(req.query.minmag, 2.5), 0, 10);
  const region = String(req.query.region || "All").trim() || "All";
  const start = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);

  let client;
  try {
    client = await getPool().connect();
    const { rows } = await client.query(
      `
      SELECT v1_id, time_utc, latitude, longitude, best_mag, best_depth_km,
             place, canonical_src_event_id, last_updated
      FROM earthquake_clusters_v1
      WHERE time_utc >= $1
      ORDER BY time_utc ASC
      LIMIT 10000
      `,
      [start.toISOString()]
    );
    const prediction = buildPrediction(rows, { region, horizonHours, minMag, lookbackDays });
    await recordPredictionRun(client, prediction).catch(err => {
      console.warn("Prediction run storage skipped:", err.message);
    });
    return res.status(200).json(prediction);
  } catch (err) {
    console.error("Predictions query error:", err);
    const msg = err.message?.toLowerCase() || "";
    const code = err.code || "";
    const errorType = code === "42P01" || msg.includes("relation") ? "schema" : "query";
    return res.status(500).json({
      error: "Failed to generate predictions",
      errorType,
      message: err.message,
      troubleshooting: errorType === "schema"
        ? "Run db/schema.sql so earthquake_clusters_v1 exists."
        : "Check Vercel logs and DATABASE_URL.",
    });
  } finally {
    if (client) client.release();
  }
};
