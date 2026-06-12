const crypto = require("crypto");
const { getPool } = require("../lib/db");
const { getBaseUrl } = require("../lib/http");
const { actionEmailHtml, sendMail } = require("../lib/mailer");
const { ensureAuthSchema, getSessionUser } = require("../lib/auth");

const CARRIER_GATEWAYS = {
  att: "txt.att.net",
  verizon: "vtext.com",
  tmobile: "tmomail.net",
  sprint: "messaging.sprintpcs.com",
};

function parseBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) return JSON.parse(req.body);
  return {};
}

// Accept "lon,lat;lon,lat;…" or a JS array of [lon,lat] pairs. Same shape as /api/earthquakes.
function parsePolygonInput(raw) {
  if (raw == null || raw === "") return null;
  let pairs;
  if (Array.isArray(raw)) {
    pairs = raw.map((p) => (Array.isArray(p) ? p.map(Number) : null)).filter(Boolean);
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
  if (pairs.length < 3 || pairs.length > 200) return null;
  for (const p of pairs) {
    if (p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    if (p[0] < -360 || p[0] > 360 || p[1] < -90 || p[1] > 90) return null;
  }
  const first = pairs[0];
  const last = pairs[pairs.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) pairs.push([first[0], first[1]]);
  return pairs;
}

function parseBboxInput(raw) {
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

function describeRegion(regionMode, lat, lon, radiusKm, polygonPoints, bboxRect) {
  if (regionMode === "polygon" && polygonPoints) {
    return `Custom polygon (${polygonPoints.length - 1} vertices)`;
  }
  if (regionMode === "bbox" && bboxRect) {
    return `Box ${bboxRect.minLat.toFixed(2)},${bboxRect.minLon.toFixed(2)} → ${bboxRect.maxLat.toFixed(2)},${bboxRect.maxLon.toFixed(2)}`;
  }
  if (regionMode === "circle" && lat != null && lon != null && radiusKm != null) {
    return `Within ${radiusKm} km of ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  }
  return "Worldwide";
}

function cleanPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return "";
}

function smsGateway(phoneE164, carrier) {
  const gateway = CARRIER_GATEWAYS[String(carrier || "").toLowerCase()];
  if (!gateway || !phoneE164) return null;
  return `${phoneE164.replace(/^\+1/, "")}@${gateway}`;
}

function baseUrl(req) {
  return getBaseUrl(req);
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket?.remoteAddress || "unknown";
}

function hashIdentifier(kind, value) {
  return crypto.createHash("sha256").update(`${kind}:${value}`).digest("hex");
}

async function enforceRateLimit(client, { kind, identifier, maxAttempts, windowSeconds }) {
  if (!identifier) return;
  const identifierHash = hashIdentifier(kind, identifier);
  const { rows } = await client.query(
    `
    SELECT COUNT(*)::int AS attempts
    FROM subscription_rate_limits
    WHERE kind = $1
      AND identifier_hash = $2
      AND created_at > NOW() - ($3 * INTERVAL '1 second')
    `,
    [kind, identifierHash, windowSeconds]
  );
  if ((rows[0]?.attempts || 0) >= maxAttempts) {
    const err = new Error("Too many subscription attempts");
    err.statusCode = 429;
    err.publicMessage = "Too many subscription attempts. Please wait a bit and try again.";
    throw err;
  }
  await client.query(
    `
    INSERT INTO subscription_rate_limits (kind, identifier_hash)
    VALUES ($1, $2)
    `,
    [kind, identifierHash]
  );
}

async function ensureSubscriptionSchema(client) {
  await ensureAuthSchema(client);
  await client.query(`
    CREATE TABLE IF NOT EXISTS alert_subscriptions (
      id UUID PRIMARY KEY,
      email TEXT,
      phone_e164 TEXT,
      sms_gateway TEXT,
      min_mag NUMERIC NOT NULL DEFAULT 5.5,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      radius_km NUMERIC,
      email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      confirm_token TEXT NOT NULL UNIQUE,
      manage_token TEXT UNIQUE,
      unsubscribe_token TEXT NOT NULL UNIQUE,
      confirmed_at TIMESTAMPTZ,
      paused_at TIMESTAMPTZ,
      unsubscribed_at TIMESTAMPTZ,
      delivery_mode TEXT NOT NULL DEFAULT 'instant',
      last_digest_sent_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL OR sms_gateway IS NOT NULL)
    )
  `);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS manage_token TEXT UNIQUE`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS delivery_mode TEXT NOT NULL DEFAULT 'instant'`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS last_digest_sent_at TIMESTAMPTZ`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES user_accounts(id) ON DELETE SET NULL`);
  // Polygon / bbox alert regions. region_mode is backfilled from legacy lat/lon/radius rows;
  // region_geom is null for worldwide and circle, set for bbox/polygon.
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS region_mode TEXT`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS region_geom GEOGRAPHY(POLYGON, 4326)`);
  await client.query(`
    UPDATE alert_subscriptions
    SET region_mode = CASE
        WHEN latitude IS NOT NULL AND longitude IS NOT NULL AND radius_km IS NOT NULL THEN 'circle'
        ELSE 'worldwide'
    END
    WHERE region_mode IS NULL
  `);
  await client.query(`ALTER TABLE alert_subscriptions ALTER COLUMN region_mode SET DEFAULT 'worldwide'`);
  await client.query(`ALTER TABLE alert_subscriptions ALTER COLUMN region_mode SET NOT NULL`);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_confirmed
    ON alert_subscriptions (confirmed_at)
    WHERE confirmed_at IS NOT NULL AND unsubscribed_at IS NULL AND paused_at IS NULL
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_min_mag
    ON alert_subscriptions (min_mag)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_region_geom
    ON alert_subscriptions USING GIST (region_geom)
    WHERE region_geom IS NOT NULL
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS subscription_alerts_sent (
      subscription_id UUID REFERENCES alert_subscriptions(id) ON DELETE CASCADE,
      v1_id UUID REFERENCES earthquake_clusters_v1(v1_id) ON DELETE CASCADE,
      canonical_src_event_id TEXT,
      threshold NUMERIC NOT NULL,
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (subscription_id, v1_id, threshold)
    )
  `);
  await client.query(`ALTER TABLE subscription_alerts_sent ADD COLUMN IF NOT EXISTS canonical_src_event_id TEXT`);
  await client.query(`
    UPDATE subscription_alerts_sent sent
    SET canonical_src_event_id = cluster.canonical_src_event_id
    FROM earthquake_clusters_v1 cluster
    WHERE sent.v1_id = cluster.v1_id
      AND sent.canonical_src_event_id IS NULL
  `);
  await client.query(`
    DELETE FROM subscription_alerts_sent a
    USING subscription_alerts_sent b
    WHERE a.ctid < b.ctid
      AND a.subscription_id = b.subscription_id
      AND a.canonical_src_event_id IS NOT NULL
      AND a.canonical_src_event_id = b.canonical_src_event_id
      AND a.threshold = b.threshold
  `);
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_alerts_sent_source
    ON subscription_alerts_sent (subscription_id, canonical_src_event_id, threshold)
    WHERE canonical_src_event_id IS NOT NULL
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS subscription_rate_limits (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      identifier_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_subscription_rate_limits_lookup
    ON subscription_rate_limits (kind, identifier_hash, created_at)
  `);
}

function dbErrorResponse(err) {
  const msg = err.message || "";
  const code = err.code || "";
  if (code === "42P01" || msg.includes("earthquake_clusters_v1")) {
    return {
      status: 500,
      body: {
        error: "Database schema is missing required earthquake tables",
        errorType: "schema",
        troubleshooting: "Run db/schema.sql or the GitHub Actions worker once so tables are created.",
      },
    };
  }
  if (code === "42501" || msg.toLowerCase().includes("permission")) {
    return {
      status: 500,
      body: {
        error: "Database user lacks permission to create or write subscription tables",
        errorType: "permission",
        troubleshooting: "Use the server-side pooled DATABASE_URL with permission to create/insert tables.",
      },
    };
  }
  return {
    status: 500,
    body: {
      error: "Failed to create subscription",
      errorType: "database",
      code,
      message: msg,
      troubleshooting: "Check that Vercel DATABASE_URL points to the Supabase pooled Postgres URL and that db/schema.sql has been run.",
    },
  };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ error: "DATABASE_URL not configured" });
  }

  let body;
  try {
    body = parseBody(req);
  } catch (_) {
    return res.status(400).json({ error: "Invalid JSON body" });
  }

  const email = String(body.email || "").trim().toLowerCase() || null;
  const phoneInput = String(body.phone || "").trim();
  const phoneE164 = cleanPhone(body.phone);
  const carrier = String(body.carrier || "").trim().toLowerCase();
  const gateway = smsGateway(phoneE164, carrier);
  const minMag = Number(body.min_mag ?? body.minMag ?? 5.5);
  let lat = body.latitude === "" || body.latitude === undefined ? null : Number(body.latitude);
  let lon = body.longitude === "" || body.longitude === undefined ? null : Number(body.longitude);
  let radiusKm = body.radius_km === "" || body.radius_km === undefined ? null : Number(body.radius_km);
  const deliveryMode = ["instant", "daily", "weekly"].includes(String(body.delivery_mode || "instant"))
    ? String(body.delivery_mode || "instant")
    : "instant";
  const emailEnabled = !!email;
  const smsEnabled = !!(phoneE164 || gateway);

  // Polygon / bbox region inputs. Same parsing shape as /api/earthquakes for consistency.
  const polygonInput = body.polygon ?? null;
  const bboxInput = body.bbox ?? null;
  let regionMode = String(body.region_mode || "").trim().toLowerCase();
  let regionWkt = null;
  const polygonPoints = parsePolygonInput(polygonInput);
  const bboxRect = parseBboxInput(bboxInput);
  // Infer mode from inputs if not explicit.
  if (!regionMode) {
    if (polygonPoints) regionMode = "polygon";
    else if (bboxRect) regionMode = "bbox";
    else if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(radiusKm)) regionMode = "circle";
    else regionMode = "worldwide";
  }
  if (!["worldwide", "circle", "bbox", "polygon"].includes(regionMode)) {
    return res.status(400).json({ error: "Invalid region_mode" });
  }
  if (regionMode === "polygon") {
    if (!polygonPoints) return res.status(400).json({ error: "Polygon region requires polygon=lon,lat;lon,lat;…" });
    regionWkt = polygonPointsToWkt(polygonPoints);
    // Polygon supersedes lat/lon/radius; the CHECK constraint allows them but null is cleaner.
    lat = null; lon = null; radiusKm = null;
  } else if (regionMode === "bbox") {
    if (!bboxRect) return res.status(400).json({ error: "Bbox region requires bbox=minLon,minLat,maxLon,maxLat" });
    regionWkt = bboxToWkt(bboxRect);
    lat = null; lon = null; radiusKm = null;
  } else if (regionMode === "worldwide") {
    lat = null; lon = null; radiusKm = null;
  }

  if (!email && !phoneE164 && !gateway) return res.status(400).json({ error: "Email or phone is required" });
  if (deliveryMode !== "instant" && !email) return res.status(400).json({ error: "Digest alerts require an email address" });
  if (email && !isValidEmail(email)) return res.status(400).json({ error: "Enter a valid email address" });
  if (phoneInput && !phoneE164) return res.status(400).json({ error: "Enter a valid US phone number" });
  if (carrier && !CARRIER_GATEWAYS[carrier]) return res.status(400).json({ error: "Unsupported SMS carrier" });
  if (!Number.isFinite(minMag) || minMag < 0 || minMag > 10) return res.status(400).json({ error: "Invalid magnitude threshold" });
  if (regionMode === "circle" && (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(radiusKm) || radiusKm <= 0)) {
    return res.status(400).json({ error: "Circle alerts require latitude, longitude, and radius_km" });
  }

  const id = crypto.randomUUID();
  const confirmToken = crypto.randomBytes(24).toString("hex");
  const manageToken = crypto.randomBytes(24).toString("hex");
  const unsubscribeToken = crypto.randomBytes(24).toString("hex");
  const confirmUrl = `${baseUrl(req)}/api/confirm?token=${confirmToken}`;
  const manageUrl = `${baseUrl(req)}/api/manage?token=${manageToken}`;
  const unsubscribeUrl = `${baseUrl(req)}/api/unsubscribe?token=${unsubscribeToken}`;
  const confirmedAt = email ? null : new Date();
  const scopeText = describeRegion(regionMode, lat, lon, radiusKm, polygonPoints, bboxRect);

  let client;
  try {
    client = await getPool().connect();
    await ensureSubscriptionSchema(client);
    const sessionUser = await getSessionUser(client, req);
    await enforceRateLimit(client, {
      kind: "ip",
      identifier: clientIp(req),
      maxAttempts: 10,
      windowSeconds: 60 * 60,
    });
    if (email) {
      await enforceRateLimit(client, {
        kind: "email",
        identifier: email,
        maxAttempts: 3,
        windowSeconds: 60 * 60,
      });
    }
    if (phoneE164) {
      await enforceRateLimit(client, {
        kind: "phone",
        identifier: phoneE164,
        maxAttempts: 3,
        windowSeconds: 60 * 60,
      });
    }
    await client.query(
      `
      INSERT INTO alert_subscriptions (
        id, email, phone_e164, sms_gateway, min_mag, latitude, longitude, radius_km,
        email_enabled, sms_enabled, delivery_mode, confirm_token, manage_token, unsubscribe_token, confirmed_at, account_id,
        region_mode, region_geom
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
        $17,
        CASE WHEN $18::text IS NULL THEN NULL ELSE ST_GeogFromText($18) END
      )
      `,
      [id, email, phoneE164 || null, gateway, minMag, lat, lon, radiusKm, emailEnabled, smsEnabled, deliveryMode, confirmToken, manageToken, unsubscribeToken, confirmedAt, sessionUser?.id || null, regionMode, regionWkt]
    );
  } catch (err) {
    console.error("Subscribe error:", err);
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.publicMessage || err.message });
    }
    const response = dbErrorResponse(err);
    return res.status(response.status).json(response.body);
  } finally {
    if (client) client.release();
  }

  const sent = email
    ? await sendMail({
        to: email,
        subject: "Confirm earthquake alerts",
        text: `Confirm your earthquake alert subscription:\n${confirmUrl}\n\nManage your alert settings:\n${manageUrl}\n\nUnsubscribe any time:\n${unsubscribeUrl}`,
        html: actionEmailHtml({
          title: "Confirm earthquake alerts",
          intro: `You're almost set. Confirm this subscription to receive earthquake alerts at magnitude ${minMag.toFixed(1)} and above.`,
          buttonText: "Confirm Alerts",
          buttonUrl: confirmUrl,
          secondaryButtonText: "Manage Settings",
          secondaryButtonUrl: manageUrl,
          secondaryText: "After confirming, you can manage, pause, or unsubscribe from this alert any time.",
          details: [
            { label: "Threshold", value: `M${minMag.toFixed(1)}+` },
            { label: "Area", value: scopeText },
            { label: "Timing", value: deliveryMode === "instant" ? "Instant alerts" : `${deliveryMode[0].toUpperCase()}${deliveryMode.slice(1)} email digest` },
            { label: "Delivery", value: [email ? "Email" : "", smsEnabled ? "SMS" : ""].filter(Boolean).join(" + ") || "Alert" },
          ],
          footerLinks: [
            { label: "Unsubscribe", url: unsubscribeUrl },
          ],
        }),
      }).catch((err) => {
        console.error("Confirmation email failed:", err);
        return false;
      })
    : false;

  return res.status(200).json({
    ok: true,
    confirmation_required: !!email,
    confirmation_email_sent: sent,
    manage_url: manageUrl,
    message: email
      ? (sent ? "Check your email to confirm alerts." : "Subscription created; SMTP is not configured for confirmation email.")
      : "Phone alert subscription is active.",
  });
};
