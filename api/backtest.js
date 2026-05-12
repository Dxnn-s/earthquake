const { getPool } = require("../lib/db");
const { requireRunnableModel } = require("../lib/model-registry");

const THRESHOLDS = [5, 6];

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

function probabilityAtLeastOne(lambda) {
  return 1 - Math.exp(-Math.max(0, lambda));
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(Number(value || 0) * factor) / factor;
}

function normalizeRows(rows, { minMag, region }) {
  return (rows || [])
    .map(row => ({
      ...row,
      time: new Date(row.time_utc),
      mag: Number(row.best_mag),
      region: extractRegion(row.place),
    }))
    .filter(row => !Number.isNaN(row.time.getTime()) && Number.isFinite(row.mag))
    .filter(row => row.mag >= minMag)
    .filter(row => region === "All" || row.region === region)
    .sort((a, b) => a.time - b.time);
}

function forecastWindow(events, { anchor, horizonHours, lookbackDays }) {
  const lookbackStart = new Date(anchor.getTime() - lookbackDays * 24 * 60 * 60 * 1000);
  const horizonEnd = new Date(anchor.getTime() + horizonHours * 60 * 60 * 1000);
  const training = events.filter(row => row.time >= lookbackStart && row.time < anchor);
  const outcome = events.filter(row => row.time >= anchor && row.time < horizonEnd);
  const trainingHours = Math.max(1, lookbackDays * 24);
  const expectedCount = (training.length / trainingHours) * horizonHours;
  const thresholdForecasts = {};
  THRESHOLDS.forEach(threshold => {
    const trainingCount = training.filter(row => row.mag >= threshold).length;
    const actualCount = outcome.filter(row => row.mag >= threshold).length;
    thresholdForecasts[`m${threshold}_plus`] = {
      probability: probabilityAtLeastOne((trainingCount / trainingHours) * horizonHours),
      occurred: actualCount > 0,
      actual_count: actualCount,
    };
  });
  return {
    anchor: anchor.toISOString(),
    actual_count: outcome.length,
    expected_count: expectedCount,
    absolute_error: Math.abs(expectedCount - outcome.length),
    thresholds: thresholdForecasts,
  };
}

function summarize(windows) {
  const count = windows.length || 1;
  const meanAbsoluteError = windows.reduce((sum, row) => sum + row.absolute_error, 0) / count;
  const meanActual = windows.reduce((sum, row) => sum + row.actual_count, 0) / count;
  const meanExpected = windows.reduce((sum, row) => sum + row.expected_count, 0) / count;
  const brier = {};
  THRESHOLDS.forEach(threshold => {
    const key = `m${threshold}_plus`;
    brier[key] = windows.reduce((sum, row) => {
      const pred = row.thresholds[key].probability;
      const actual = row.thresholds[key].occurred ? 1 : 0;
      return sum + (pred - actual) ** 2;
    }, 0) / count;
  });
  const calibration = {};
  THRESHOLDS.forEach(threshold => {
    const key = `m${threshold}_plus`;
    const meanForecast = windows.reduce((sum, row) => sum + row.thresholds[key].probability, 0) / count;
    const observedRate = windows.reduce((sum, row) => sum + (row.thresholds[key].occurred ? 1 : 0), 0) / count;
    calibration[key] = {
      mean_forecast_probability: round(meanForecast, 4),
      observed_frequency: round(observedRate, 4),
      calibration_gap: round(meanForecast - observedRate, 4),
    };
  });
  return {
    windows: windows.length,
    mean_absolute_count_error: round(meanAbsoluteError, 3),
    mean_actual_count: round(meanActual, 3),
    mean_expected_count: round(meanExpected, 3),
    brier_scores: Object.fromEntries(Object.entries(brier).map(([key, value]) => [key, round(value, 4)])),
    calibration,
  };
}

module.exports = async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!process.env.DATABASE_URL) return res.status(500).json({ error: "DATABASE_URL not configured" });

  const horizonHours = clamp(parseNumber(req.query.horizon_hours, 24), 1, 168);
  const lookbackDays = clamp(parseNumber(req.query.lookback_days, 30), 2, 365);
  const minMag = clamp(parseNumber(req.query.minmag, 2.5), 0, 10);
  const periods = clamp(Math.floor(parseNumber(req.query.periods, 14)), 3, 60);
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
  const now = new Date();
  const totalHours = lookbackDays * 24 + periods * horizonHours;
  const start = new Date(now.getTime() - totalHours * 60 * 60 * 1000);

  let client;
  try {
    client = await getPool().connect();
    const { rows } = await client.query(
      `
      SELECT v1_id, time_utc, best_mag, place
      FROM earthquake_clusters_v1
      WHERE time_utc >= $1
      ORDER BY time_utc DESC
      LIMIT 50000
      `,
      [start.toISOString()]
    );
    const events = normalizeRows(rows, { minMag, region });
    const windows = [];
    for (let i = periods; i >= 1; i -= 1) {
      const anchor = new Date(now.getTime() - i * horizonHours * 60 * 60 * 1000);
      windows.push(forecastWindow(events, { anchor, horizonHours, lookbackDays }));
    }
    return res.status(200).json({
      model_id: model.model_id,
      model_family: model.model_family,
      model_version: model.model_version,
      model_label: model.label,
      region,
      horizon_hours: horizonHours,
      lookback_days: lookbackDays,
      min_magnitude: minMag,
      periods,
      generated_at: now.toISOString(),
      data_window: { started_at: start.toISOString(), ended_at: now.toISOString(), event_count: events.length },
      summary: summarize(windows),
      windows: windows.slice(-12).map(row => ({
        anchor: row.anchor,
        actual_count: row.actual_count,
        expected_count: round(row.expected_count, 2),
        absolute_error: round(row.absolute_error, 2),
        thresholds: Object.fromEntries(Object.entries(row.thresholds).map(([key, value]) => [key, {
          probability: round(value.probability, 3),
          occurred: value.occurred,
          actual_count: value.actual_count,
        }])),
      })),
    });
  } catch (err) {
    console.error("Backtest query error:", err);
    const msg = err.message?.toLowerCase() || "";
    const code = err.code || "";
    const errorType = code === "42P01" || msg.includes("relation") ? "schema" : "query";
    return res.status(500).json({
      error: "Failed to run backtest",
      errorType,
      message: err.message,
      troubleshooting: errorType === "schema" ? "Run db/schema.sql so earthquake_clusters_v1 exists." : "Check Vercel logs and DATABASE_URL.",
    });
  } finally {
    if (client) client.release();
  }
};
