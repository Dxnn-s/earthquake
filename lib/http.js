function parseNumber(value, fallback = undefined) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function parseLimit(value, fallback, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

function firstHeaderValue(value) {
  return String(value || "").split(",")[0].trim();
}

function getBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL;

  const host = firstHeaderValue(req.headers["x-forwarded-host"]) || req.headers.host || "localhost";
  const forwardedProto = firstHeaderValue(req.headers["x-forwarded-proto"]);
  const proto = forwardedProto || (String(host).includes("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

module.exports = { getBaseUrl, parseLimit, parseNumber };
