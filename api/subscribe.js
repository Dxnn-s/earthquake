const crypto = require("crypto");
const { getPool } = require("./db");
const { hasSmtpConfig, sendMail } = require("./mailer");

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
  return process.env.PUBLIC_BASE_URL || `https://${req.headers.host}`;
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
  const phoneE164 = cleanPhone(body.phone);
  const carrier = String(body.carrier || "").trim().toLowerCase();
  const gateway = smsGateway(phoneE164, carrier);
  const minMag = Number(body.min_mag ?? body.minMag ?? 5.5);
  const lat = body.latitude === "" || body.latitude === undefined ? null : Number(body.latitude);
  const lon = body.longitude === "" || body.longitude === undefined ? null : Number(body.longitude);
  const radiusKm = body.radius_km === "" || body.radius_km === undefined ? null : Number(body.radius_km);
  const emailEnabled = !!email;
  const smsEnabled = !!(phoneE164 || gateway);

  if (!email && !phoneE164 && !gateway) return res.status(400).json({ error: "Email or phone is required" });
  if (!Number.isFinite(minMag) || minMag < 0 || minMag > 10) return res.status(400).json({ error: "Invalid magnitude threshold" });
  if ((lat !== null || lon !== null || radiusKm !== null) && (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(radiusKm) || radiusKm <= 0)) {
    return res.status(400).json({ error: "Location alerts require latitude, longitude, and radius_km" });
  }

  const id = crypto.randomUUID();
  const confirmToken = crypto.randomBytes(24).toString("hex");
  const unsubscribeToken = crypto.randomBytes(24).toString("hex");
  const confirmUrl = `${baseUrl(req)}/api/confirm?token=${confirmToken}`;
  const unsubscribeUrl = `${baseUrl(req)}/api/unsubscribe?token=${unsubscribeToken}`;
  const confirmedAt = email ? null : new Date();

  const client = await getPool().connect();
  try {
    await client.query(
      `
      INSERT INTO alert_subscriptions (
        id, email, phone_e164, sms_gateway, min_mag, latitude, longitude, radius_km,
        email_enabled, sms_enabled, confirm_token, unsubscribe_token, confirmed_at
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      `,
      [id, email, phoneE164 || null, gateway, minMag, lat, lon, radiusKm, emailEnabled, smsEnabled, confirmToken, unsubscribeToken, confirmedAt]
    );
  } catch (err) {
    console.error("Subscribe error:", err);
    return res.status(500).json({ error: "Failed to create subscription" });
  } finally {
    client.release();
  }

  const sent = email
    ? await sendMail({
        to: email,
        subject: "Confirm earthquake alerts",
        text: `Confirm your earthquake alert subscription:\n${confirmUrl}\n\nUnsubscribe any time:\n${unsubscribeUrl}`,
      }).catch((err) => {
        console.error("Confirmation email failed:", err);
        return false;
      })
    : false;

  return res.status(200).json({
    ok: true,
    confirmation_required: !!email,
    confirmation_email_sent: sent,
    message: email
      ? (sent ? "Check your email to confirm alerts." : "Subscription created; SMTP is not configured for confirmation email.")
      : "Phone alert subscription is active.",
  });
};
