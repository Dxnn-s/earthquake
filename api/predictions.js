const { getPool } = require("../lib/db");
const { listModels, requireRunnableModel } = require("../lib/model-registry");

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

function buildPrediction(rows, { model, region, horizonHours, minMag, lookbackDays }) {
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

  if (model.model_id === "aftershock_omori_v1") {
    const mainshocks = events
      .filter(row => row.mag >= 5 && row.time >= baselineStart)
      .map(row => {
        const ageHours = Math.max(0.25, (now - row.time) / 36e5);
        return { row, influence: ((row.mag - 4.5) ** 1.35) / (ageHours + 1) };
      })
      .sort((a, b) => b.influence - a.influence);
    const aftershockIndex = mainshocks.reduce((sum, item) => sum + item.influence, 0);
    const probability = poissonAtLeastOne(aftershockIndex * (horizonHours / 24) * 0.18);
    magnitudeProbabilities.prob_aftershock_sequence = round(probability, 3);
    explanations.push(`${mainshocks.length} recent M5+ mainshock candidates were included in the aftershock decay score.`);
    if (mainshocks[0]) {
      explanations.push(`Highest aftershock influence comes from M${mainshocks[0].row.mag.toFixed(1)} near ${mainshocks[0].row.place || "an unknown location"}.`);
    }
  }

  return {
    model_id: model.model_id,
    model_family: model.model_family,
    model_version: model.model_version,
    model_label: model.label,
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

module.exports = async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (req.query.models === "1" || req.query.models === "true") {
    return res.status(200).json({ models: listModels() });
  }
  if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL not configured" });

  const horizonHours = clamp(parseNumber(req.query.horizon_hours, 24), 1, 168);
  const lookbackDays = clamp(parseNumber(req.query.lookback_days, 30), 2, 365);
  const minMag = clamp(parseNumber(req.query.minmag, 2.5), 0, 10);
  const region = String(req.query.region || "All").trim() || "All";
  let model;
  try {
    model = requireRunnableModel(String(req.query.model_id || "baseline_rate_poisson_v1"));
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      error: err.message,
      model: err.model,
      available_status: "registered_not_implemented",
    });
  }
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
      ORDER BY time_utc DESC
      LIMIT 10000
      `,
      [start.toISOString()]
    );
    const prediction = buildPrediction(rows, { model, region, horizonHours, minMag, lookbackDays });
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
