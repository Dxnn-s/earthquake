// Shared spatial input parsing for earthquake queries and alert subscriptions.
// Accepts string forms (the public API shape) or JavaScript arrays (handy for
// the frontend posting JSON). Returns null on any malformed input.

const POLYGON_MIN_VERTICES = 3;
const POLYGON_MAX_VERTICES = 200;

function parseBbox(raw) {
  if (raw == null || raw === "") return null;
  const parts = Array.isArray(raw)
    ? raw.map(Number)
    : String(raw).split(",").map((v) => Number(v));
  if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) return null;
  const [minLon, minLat, maxLon, maxLat] = parts;
  if (minLat < -90 || maxLat > 90 || minLat > maxLat) return null;
  if (minLon < -360 || maxLon > 360 || minLon > maxLon) return null;
  return { minLon, minLat, maxLon, maxLat };
}

function parsePolygon(raw) {
  if (raw == null || raw === "") return null;
  let pairs;
  if (Array.isArray(raw)) {
    pairs = raw
      .map((p) => (Array.isArray(p) ? p.map(Number) : null))
      .filter(Boolean);
  } else if (typeof raw === "string") {
    if (raw.includes(";")) {
      pairs = raw.split(";").map((p) => p.split(",").map(Number));
    } else {
      const flat = raw.split(",").map(Number);
      if (flat.length % 2 !== 0) return null;
      pairs = [];
      for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
    }
  } else {
    return null;
  }
  if (pairs.length < POLYGON_MIN_VERTICES || pairs.length > POLYGON_MAX_VERTICES) return null;
  for (const p of pairs) {
    if (p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    if (p[0] < -360 || p[0] > 360 || p[1] < -90 || p[1] > 90) return null;
  }
  // Close the ring if the caller did not.
  const first = pairs[0];
  const last = pairs[pairs.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) pairs.push([first[0], first[1]]);
  return pairs;
}

function polygonPointsToWkt(points) {
  const inner = points.map(([lon, lat]) => `${lon} ${lat}`).join(", ");
  return `SRID=4326;POLYGON((${inner}))`;
}

function bboxToWkt({ minLon, minLat, maxLon, maxLat }) {
  const ring = [
    [minLon, minLat], [maxLon, minLat], [maxLon, maxLat], [minLon, maxLat], [minLon, minLat],
  ];
  return polygonPointsToWkt(ring);
}

module.exports = {
  parseBbox,
  parsePolygon,
  polygonPointsToWkt,
  bboxToWkt,
  POLYGON_MIN_VERTICES,
  POLYGON_MAX_VERTICES,
};
