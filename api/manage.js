const crypto = require("crypto");
const { getPool } = require("../lib/db");
const { getBaseUrl } = require("../lib/http");
const { actionEmailHtml, sendMail } = require("../lib/mailer");
const {
  clearSessionCookie,
  createSession,
  destroySession,
  ensureAuthSchema,
  getSessionUser,
  hashPassword,
  isValidEmail: isValidAccountEmail,
  sessionCookie,
  verifyPassword,
} = require("../lib/auth");

const CARRIER_GATEWAYS = {
  att: "txt.att.net",
  verizon: "vtext.com",
  tmobile: "tmomail.net",
  sprint: "messaging.sprintpcs.com",
};

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function baseUrl(req) {
  return getBaseUrl(req);
}

function cleanPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return "";
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function displayPhone(phoneE164) {
  return String(phoneE164 || "").replace(/^\+1/, "");
}

function smsGateway(phoneE164, carrier) {
  const gateway = CARRIER_GATEWAYS[String(carrier || "").toLowerCase()];
  if (!gateway || !phoneE164) return null;
  return `${phoneE164.replace(/^\+1/, "")}@${gateway}`;
}

function parseBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) {
    const type = String(req.headers["content-type"] || "");
    if (type.includes("application/json")) return JSON.parse(req.body);
    return Object.fromEntries(new URLSearchParams(req.body));
  }
  return {};
}

function wantsJson(req) {
  return String(req.headers.accept || "").includes("application/json") ||
    String(req.headers["content-type"] || "").includes("application/json") ||
    req.query.auth;
}

function selected(value, current) {
  return String(value) === String(current || "") ? "selected" : "";
}

function checked(value) {
  return value ? "checked" : "";
}

function deliveryLabel(value) {
  if (value === "daily") return "Daily email digest";
  if (value === "weekly") return "Weekly email digest";
  return "Instant alerts";
}

function alertScope(sub) {
  const mode = (sub.region_mode || "").toLowerCase();
  if (mode === "polygon") {
    const n = Number(sub.region_vertex_count);
    return Number.isFinite(n) && n > 0 ? `Custom polygon (${n} vertices)` : "Custom polygon";
  }
  if (mode === "bbox") return "Bounding box";
  if (sub.latitude != null && sub.longitude != null && sub.radius_km != null) {
    return `Within ${Number(sub.radius_km).toFixed(0)} km of ${Number(sub.latitude).toFixed(4)}, ${Number(sub.longitude).toFixed(4)}`;
  }
  return "Worldwide";
}

function testAlertText(sub) {
  return [
    "This is a test earthquake alert.",
    "",
    `Threshold: M${Number(sub.min_mag || 5.5).toFixed(1)}+`,
    `Area: ${alertScope(sub)}`,
    "",
    "If you received this, your alert delivery path is working.",
  ].join("\n");
}

function maskRecipient(value) {
  const raw = String(value || "");
  if (!raw) return "";
  if (raw.includes("@")) {
    const [name, domain] = raw.split("@");
    return `${name.slice(0, 2)}***@${domain || "unknown"}`;
  }
  return `${raw.slice(0, 3)}***${raw.slice(-2)}`;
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
    const err = new Error("Too many attempts");
    err.statusCode = 429;
    err.publicMessage = "Too many attempts. Please wait a bit and try again.";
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

async function recordDeliveryLog(client, { sub, channel, status, recipient, error }) {
  await client.query(
    `
    INSERT INTO alert_delivery_logs (
      subscription_id, event_label, channel, status, recipient_hint, error_message
    )
    VALUES ($1, $2, $3, $4, $5, $6)
    `,
    [sub.id, "test-alert", channel, status, maskRecipient(recipient), error ? String(error).slice(0, 500) : null]
  );
}

async function sendSmsGateway(to, body) {
  if (!to) return false;
  return sendMail({
    to,
    subject: "Earthquake test",
    text: body,
  });
}

async function sendTwilioSms(to, body) {
  if (!to) return false;
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from || typeof fetch !== "function") return false;
  const params = new URLSearchParams({ From: from, To: to, Body: body });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Twilio HTTP ${res.status}${text ? `: ${text.slice(0, 160)}` : ""}`);
  }
  return true;
}

async function sendTestAlert(req, client, sub) {
  const manageUrl = `${baseUrl(req)}/api/manage?token=${sub.manage_token || sub.unsubscribe_token}`;
  const text = testAlertText(sub);
  const results = [];
  if (sub.email_enabled && sub.email) {
    let sent = false;
    let error = "";
    try {
      sent = await sendMail({
        to: sub.email,
        subject: "Test earthquake alert",
        text,
        html: actionEmailHtml({
          title: "Test Earthquake Alert",
          intro: "This is a test message for your earthquake alert subscription.",
          buttonText: "Manage Settings",
          buttonUrl: manageUrl,
          secondaryText: "If you received this, your email alert delivery path is working.",
          details: [
            { label: "Threshold", value: `M${Number(sub.min_mag || 5.5).toFixed(1)}+` },
            { label: "Area", value: alertScope(sub) },
            { label: "Type", value: "Test alert" },
          ],
        }),
      });
    } catch (err) {
      error = err.message;
    }
    await recordDeliveryLog(client, { sub, channel: "email", status: sent ? "sent" : "failed", recipient: sub.email, error });
    results.push({ channel: "email", sent });
  }
  if (sub.sms_enabled && sub.sms_gateway) {
    let sent = false;
    let error = "";
    try {
      sent = await sendSmsGateway(sub.sms_gateway, text);
    } catch (err) {
      error = err.message;
    }
    await recordDeliveryLog(client, { sub, channel: "sms_gateway", status: sent ? "sent" : "failed", recipient: sub.sms_gateway, error });
    results.push({ channel: "SMS gateway", sent });
  }
  if (sub.sms_enabled && sub.phone_e164 && !sub.sms_gateway) {
    let sent = false;
    let error = "";
    try {
      sent = await sendTwilioSms(sub.phone_e164, `TEST earthquake alert: M${Number(sub.min_mag || 5.5).toFixed(1)}+ ${alertScope(sub)}.`);
    } catch (err) {
      error = err.message;
    }
    await recordDeliveryLog(client, { sub, channel: "twilio", status: sent ? "sent" : "failed", recipient: sub.phone_e164, error });
    results.push({ channel: "Twilio SMS", sent });
  }
  if (!results.length) {
    return { ok: false, message: "No active delivery channel is configured for this subscription." };
  }
  const sentChannels = results.filter(r => r.sent).map(r => r.channel);
  if (sentChannels.length) return { ok: true, message: `Test alert sent through: ${sentChannels.join(", ")}.` };
  return { ok: false, message: "Test alert could not be sent. Check SMTP/Twilio environment variables and provider logs." };
}

function page({ req, sub, token, message = "", error = "" }) {
  const formToken = escapeHtml(token || sub.manage_token || sub.unsubscribe_token);
  const homeUrl = escapeHtml(baseUrl(req));
  const active = !sub.paused_at && !sub.unsubscribed_at;
  const unsubUrl = `${baseUrl(req)}/api/unsubscribe?token=${encodeURIComponent(sub.unsubscribe_token)}`;
  return `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Manage Earthquake Alerts</title>
      <style>
        :root { color-scheme: light dark; }
        body { margin:0; background:#f0f4f8; color:#1a2744; font-family:system-ui,-apple-system,Segoe UI,sans-serif; }
        main { min-height:100vh; display:grid; place-items:center; padding:24px; }
        section { width:min(760px,100%); background:#fff; border:1px solid #c5d2e6; border-radius:10px; padding:24px; box-shadow:0 10px 30px rgba(26,39,68,.08); }
        h1 { margin:0; font-size:26px; }
        p { color:#4a5e80; line-height:1.5; }
        form { display:grid; gap:16px; margin-top:18px; }
        fieldset { border:1px solid #d7e0ef; border-radius:8px; padding:14px; }
        legend { font-weight:800; padding:0 6px; }
        label { display:grid; gap:6px; font-size:13px; font-weight:800; color:#4a5e80; }
        input, select { min-height:40px; border:1px solid #c5d2e6; border-radius:8px; padding:8px 10px; font:inherit; }
        .grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
        .three { grid-template-columns:repeat(3,minmax(0,1fr)); }
        .check { display:flex; align-items:center; gap:8px; font-weight:800; color:#1a2744; }
        .check input { min-height:auto; }
        .preset-row { display:flex; gap:8px; flex-wrap:wrap; margin:16px 0 6px; }
        .preset-row button { background:#e8f0ff; color:#1d4ed8; border:1px solid #bfdbfe; }
        .helper-row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-top:10px; }
        .helper-row button { background:#334155; }
        .preview { display:block; color:#64748b; font-size:13px; margin-top:6px; }
        .actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
        button, a.button { border:0; border-radius:8px; background:#2563eb; color:#fff; padding:11px 16px; font-weight:800; text-decoration:none; cursor:pointer; }
        a.secondary { color:#2563eb; font-weight:800; }
        .danger { background:#dc2626; }
        .notice { padding:10px 12px; border-radius:8px; font-weight:800; }
        .ok { background:#dcfce7; color:#166534; }
        .err { background:#fee2e2; color:#991b1b; }
        @media (max-width: 640px) { .grid, .three { grid-template-columns:1fr; } }
      </style>
    </head>
    <body>
      <main>
        <section>
          <h1>Manage Earthquake Alerts</h1>
          <p>${active ? "This alert is active." : "This alert is paused or unsubscribed."} Update the rule below, then save your changes. Test alerts use the saved settings shown here.</p>
          ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ""}
          ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ""}
          <div class="preset-row" aria-label="Alert presets">
            <button type="button" data-preset="major">Major worldwide</button>
            <button type="button" data-preset="strong">Strong nearby</button>
            <button type="button" data-preset="local">Local noticeable</button>
            <button type="button" data-preset="tsunami">Tsunami-watch style</button>
          </div>
        <small id="managePreview" class="preview">Current rule: M${escapeHtml(Number(sub.min_mag || 5.5).toFixed(1))}+ ${escapeHtml(alertScope(sub))}</small>
          <form method="post" action="/api/manage">
            <input type="hidden" name="token" value="${formToken}" />
            <fieldset>
              <legend>Delivery</legend>
              <div class="grid">
                <label>Email
                  <input type="email" name="email" value="${escapeHtml(sub.email || "")}" />
                </label>
                <label>Phone
                  <input type="tel" name="phone" value="${escapeHtml(displayPhone(sub.phone_e164))}" />
                </label>
                <label>Carrier
                  <select name="carrier">
                    <option value="" ${selected("", sub.carrier)}>Twilio or none</option>
                    <option value="att" ${selected("att", sub.carrier)}>AT&amp;T gateway</option>
                    <option value="verizon" ${selected("verizon", sub.carrier)}>Verizon gateway</option>
                    <option value="tmobile" ${selected("tmobile", sub.carrier)}>T-Mobile gateway</option>
                    <option value="sprint" ${selected("sprint", sub.carrier)}>Sprint gateway</option>
                  </select>
                </label>
                <label>Minimum magnitude
                  <input type="number" name="min_mag" min="0" max="10" step="0.1" value="${escapeHtml(Number(sub.min_mag || 5.5).toFixed(1))}" />
                </label>
                <label>Alert timing
                  <select name="delivery_mode">
                    <option value="instant" ${selected("instant", sub.delivery_mode || "instant")}>Instant alerts</option>
                    <option value="daily" ${selected("daily", sub.delivery_mode)}>Daily email digest</option>
                    <option value="weekly" ${selected("weekly", sub.delivery_mode)}>Weekly email digest</option>
                  </select>
                </label>
              </div>
            </fieldset>
            <fieldset>
              <legend>Location Filter</legend>
              <p>Leave latitude, longitude, and radius blank for worldwide alerts.</p>
              ${(sub.region_mode === "polygon" || sub.region_mode === "bbox") ? `
              <p class="preview"><strong>Current area: ${alertScope(sub)}.</strong> Saving lat/lon/radius here will replace the custom shape with a circle.</p>
              ` : ""}
              <div class="grid three">
                <label>Latitude
                  <input type="number" name="latitude" step="0.0001" value="${escapeHtml(sub.latitude ?? "")}" />
                </label>
                <label>Longitude
                  <input type="number" name="longitude" step="0.0001" value="${escapeHtml(sub.longitude ?? "")}" />
                </label>
                <label>Radius km
                  <input type="number" name="radius_km" min="1" step="1" value="${escapeHtml(sub.radius_km ?? "")}" />
                </label>
              </div>
              <div class="helper-row">
                <button id="manageUseLocation" type="button">Use My Location</button>
                <span id="manageLocationStatus" class="preview"></span>
              </div>
            </fieldset>
            <label class="check">
              <input type="checkbox" name="paused" value="1" ${checked(sub.paused_at)} />
              Pause this alert
            </label>
            <div class="actions">
              <button type="submit">Save Changes</button>
              <button type="submit" name="action" value="test" style="background:#0f172a;">Send Test Alert</button>
              <a class="button danger" href="${escapeHtml(unsubUrl)}">Unsubscribe</a>
              <a class="secondary" href="${homeUrl}">Back to dashboard</a>
            </div>
          </form>
        </section>
      </main>
      <script>
        (function () {
          const form = document.querySelector('form');
          if (!form) return;
          const preview = document.getElementById('managePreview');
          const locationStatus = document.getElementById('manageLocationStatus');
          const presets = {
            major: { mag: '7.0', radius: '' },
            strong: { mag: '5.0', radius: '500' },
            local: { mag: '3.0', radius: '100' },
            tsunami: { mag: '6.5', radius: '' },
          };
          const fields = {
            mag: form.elements.min_mag,
            mode: form.elements.delivery_mode,
            lat: form.elements.latitude,
            lon: form.elements.longitude,
            radius: form.elements.radius_km,
          };
          function updatePreview() {
            if (!preview) return;
            const mag = Number(fields.mag.value || 5.5).toFixed(1);
            const timing = fields.mode.value === 'daily' ? 'daily digest' : (fields.mode.value === 'weekly' ? 'weekly digest' : 'instant');
            const hasLocation = fields.lat.value && fields.lon.value && fields.radius.value;
            preview.textContent = hasLocation
              ? 'Current rule: M' + mag + '+ within ' + fields.radius.value + ' km of ' + fields.lat.value + ', ' + fields.lon.value + ' (' + timing + ')'
              : 'Current rule: M' + mag + '+ worldwide (' + timing + ')';
          }
          document.querySelectorAll('[data-preset]').forEach(button => {
            button.addEventListener('click', () => {
              const preset = presets[button.dataset.preset];
              if (!preset) return;
              fields.mag.value = preset.mag;
              fields.radius.value = preset.radius;
              if (!preset.radius) {
                fields.lat.value = '';
                fields.lon.value = '';
              }
              updatePreview();
            });
          });
          document.getElementById('manageUseLocation')?.addEventListener('click', () => {
            if (!navigator.geolocation) {
              if (locationStatus) locationStatus.textContent = 'Location is not available in this browser.';
              return;
            }
            if (locationStatus) locationStatus.textContent = 'Requesting location...';
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                fields.lat.value = pos.coords.latitude.toFixed(4);
                fields.lon.value = pos.coords.longitude.toFixed(4);
                if (!fields.radius.value) fields.radius.value = '100';
                if (locationStatus) locationStatus.textContent = 'Location filled.';
                updatePreview();
              },
              () => {
                if (locationStatus) locationStatus.textContent = 'Location permission was not granted.';
              },
              { enableHighAccuracy: false, timeout: 10000 }
            );
          });
          ['input', 'change'].forEach(eventName => {
            form.addEventListener(eventName, updatePreview);
          });
          updatePreview();
        })();
      </script>
    </body>
  </html>`;
}

function errorPage(req, title, message, status = 400) {
  return {
    status,
    html: `<!doctype html><html><body style="font-family:system-ui;padding:32px;background:#f0f4f8;color:#1a2744;"><main style="max-width:620px;margin:auto;background:#fff;border:1px solid #c5d2e6;border-radius:10px;padding:24px;"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><a href="${escapeHtml(baseUrl(req))}">Back to dashboard</a></main></body></html>`,
  };
}

async function ensureManageColumns(client) {
  await ensureAuthSchema(client);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS manage_token TEXT UNIQUE`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS delivery_mode TEXT NOT NULL DEFAULT 'instant'`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS last_digest_sent_at TIMESTAMPTZ`);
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
}

function publicSubscription(row) {
  return {
    id: row.id,
    email: row.email,
    phone_e164: row.phone_e164,
    min_mag: row.min_mag,
    latitude: row.latitude,
    longitude: row.longitude,
    radius_km: row.radius_km,
    region_mode: row.region_mode || null,
    region_vertex_count: row.region_vertex_count ?? null,
    delivery_mode: row.delivery_mode || "instant",
    confirmed_at: row.confirmed_at,
    paused_at: row.paused_at,
    created_at: row.created_at,
    manage_url: row.manage_token ? `/api/manage?token=${row.manage_token}` : null,
  };
}

function publicDeliveryLog(row) {
  return {
    id: row.id,
    subscription_id: row.subscription_id,
    v1_id: row.v1_id,
    event_label: row.event_label,
    channel: row.channel,
    status: row.status,
    recipient_hint: row.recipient_hint,
    error_message: row.error_message,
    created_at: row.created_at,
  };
}

async function handleAuth(req, res, client) {
  await ensureManageColumns(client);
  const body = req.method === "POST" ? parseBody(req) : {};
  const action = String(body.action || req.query.auth || "");

  if (req.method === "GET" && action === "me") {
    const user = await getSessionUser(client, req);
    if (!user) return res.status(200).json({ user: null, subscriptions: [] });
    const { rows } = await client.query(
      `
      SELECT id, email, phone_e164, min_mag, latitude, longitude, radius_km,
             delivery_mode, confirmed_at, paused_at, created_at, manage_token,
             region_mode,
             CASE WHEN region_geom IS NULL THEN NULL
                  ELSE ST_NPoints(region_geom::geometry) - 1
             END AS region_vertex_count
      FROM alert_subscriptions
      WHERE account_id = $1
        AND unsubscribed_at IS NULL
      ORDER BY created_at DESC
      LIMIT 50
      `,
      [user.id]
    );
    const subscriptionIds = rows.map(row => row.id);
    let logs = [];
    if (subscriptionIds.length) {
      const logResult = await client.query(
        `
        SELECT id, subscription_id, v1_id, event_label, channel, status,
               recipient_hint, error_message, created_at
        FROM alert_delivery_logs
        WHERE subscription_id = ANY($1::uuid[])
        ORDER BY created_at DESC
        LIMIT 20
        `,
        [subscriptionIds]
      );
      logs = logResult.rows.map(publicDeliveryLog);
    }
    return res.status(200).json({
      user: { id: user.id, email: user.email },
      subscriptions: rows.map(publicSubscription),
      delivery_logs: logs,
    });
  }

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  if (action === "logout") {
    await destroySession(client, req);
    res.setHeader("Set-Cookie", clearSessionCookie());
    return res.status(200).json({ ok: true });
  }

  if (action === "test_subscription") {
    const user = await getSessionUser(client, req);
    if (!user) return res.status(401).json({ error: "Sign in to send a test alert" });
    const subscriptionId = String(body.subscription_id || "");
    if (!subscriptionId) return res.status(400).json({ error: "Missing subscription id" });
    const { rows } = await client.query(
      `
      SELECT *
      FROM alert_subscriptions
      WHERE id = $1
        AND account_id = $2
        AND unsubscribed_at IS NULL
      LIMIT 1
      `,
      [subscriptionId, user.id]
    );
    const sub = rows[0];
    if (!sub) return res.status(404).json({ error: "Subscription not found" });
    sub.carrier = inferCarrier(sub);
    const result = await sendTestAlert(req, client, sub);
    return res.status(result.ok ? 200 : 400).json(result);
  }

  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!isValidAccountEmail(email)) return res.status(400).json({ error: "Enter a valid email address" });
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });

  if (action === "register" || action === "login") {
    await enforceRateLimit(client, {
      kind: `auth:${action}:ip`,
      identifier: clientIp(req),
      maxAttempts: action === "login" ? 20 : 10,
      windowSeconds: 60 * 60,
    });
    await enforceRateLimit(client, {
      kind: `auth:${action}:email`,
      identifier: email,
      maxAttempts: action === "login" ? 10 : 5,
      windowSeconds: 60 * 60,
    });
  }

  if (action === "register") {
    const accountId = crypto.randomUUID();
    try {
      await client.query(
        `
        INSERT INTO user_accounts (id, email, password_hash)
        VALUES ($1, $2, $3)
        `,
        [accountId, email, hashPassword(password)]
      );
    } catch (err) {
      if (err.code === "23505") return res.status(409).json({ error: "An account with this email already exists" });
      throw err;
    }
    await client.query(
      `
      UPDATE alert_subscriptions
      SET account_id = $1, updated_at = NOW()
      WHERE lower(email) = $2
        AND account_id IS NULL
      `,
      [accountId, email]
    );
    const token = await createSession(client, accountId);
    res.setHeader("Set-Cookie", sessionCookie(token));
    return res.status(201).json({ ok: true, user: { id: accountId, email } });
  }

  if (action === "login") {
    const { rows } = await client.query(`SELECT id, email, password_hash FROM user_accounts WHERE email = $1 LIMIT 1`, [email]);
    const account = rows[0];
    if (!account || !verifyPassword(password, account.password_hash)) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    const token = await createSession(client, account.id);
    res.setHeader("Set-Cookie", sessionCookie(token));
    return res.status(200).json({ ok: true, user: { id: account.id, email: account.email } });
  }

  return res.status(400).json({ error: "Unknown auth action" });
}

function inferCarrier(row) {
  const gateway = String(row.sms_gateway || "");
  if (gateway.endsWith("@txt.att.net")) return "att";
  if (gateway.endsWith("@vtext.com")) return "verizon";
  if (gateway.endsWith("@tmomail.net")) return "tmobile";
  if (gateway.endsWith("@messaging.sprintpcs.com")) return "sprint";
  return "";
}

async function loadSubscription(client, token) {
  const { rows } = await client.query(
    `
    SELECT *,
           CASE WHEN region_geom IS NULL THEN NULL
                ELSE ST_NPoints(region_geom::geometry) - 1
           END AS region_vertex_count
    FROM alert_subscriptions
    WHERE manage_token = $1 OR (manage_token IS NULL AND unsubscribe_token = $1)
    LIMIT 1
    `,
    [token]
  );
  const row = rows[0];
  if (row) row.carrier = inferCarrier(row);
  return row;
}

async function attachSubscriptionToSessionUser(client, req, sub) {
  if (!sub || sub.account_id) return sub;
  const user = await getSessionUser(client, req);
  if (!user) return sub;
  if (!sub.email || String(sub.email).toLowerCase() !== String(user.email).toLowerCase()) return sub;
  const { rows } = await client.query(
    `
    UPDATE alert_subscriptions
    SET account_id = $2, updated_at = NOW()
    WHERE id = $1
      AND account_id IS NULL
    RETURNING *
    `,
    [sub.id, user.id]
  );
  const updated = rows[0] || sub;
  updated.carrier = inferCarrier(updated);
  return updated;
}

module.exports = async (req, res) => {
  if (!process.env.DATABASE_URL) {
    return res.status(500).send(errorPage(req, "Setup Needed", "DATABASE_URL is not configured.", 500).html);
  }
  let body;
  try {
    body = req.method === "POST" ? parseBody(req) : {};
  } catch (_) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  const isAuthRequest = !!req.query.auth || (req.method === "POST" && wantsJson(req) && body.action);
  const token = String(req.method === "POST" ? body.token || "" : req.query.token || "");
  if (!token && !isAuthRequest) {
    const err = errorPage(req, "Missing Token", "This management link is incomplete.");
    return res.status(err.status).send(err.html);
  }

  let client;
  try {
    client = await getPool().connect();
    await ensureManageColumns(client);

    if (isAuthRequest) {
      return await handleAuth(req, res, client);
    }

    let sub = await loadSubscription(client, token);
    if (!sub) {
      const err = errorPage(req, "Subscription Not Found", "This management link does not match a subscription.", 404);
      return res.status(err.status).send(err.html);
    }
    sub = await attachSubscriptionToSessionUser(client, req, sub);

    if (req.method === "GET") {
      return res.status(200).send(page({ req, sub, token }));
    }
    if (req.method !== "POST") {
      return res.status(405).send("Method not allowed");
    }

    const body = parseBody(req);
    if (body.action === "test") {
      try {
        const result = await sendTestAlert(req, client, sub);
        return res.status(result.ok ? 200 : 400).send(page({
          req,
          sub,
          token,
          message: result.ok ? result.message : "",
          error: result.ok ? "" : result.message,
        }));
      } catch (err) {
        console.error("Test alert error:", err);
        return res.status(500).send(page({
          req,
          sub,
          token,
          error: `Test alert failed: ${err.message}`,
        }));
      }
    }

    const email = String(body.email || "").trim().toLowerCase() || null;
    const phoneInput = String(body.phone || "").trim();
    const phoneE164 = cleanPhone(phoneInput);
    const carrier = String(body.carrier || "").trim().toLowerCase();
    const gateway = smsGateway(phoneE164, carrier);
    const minMag = Number(body.min_mag || 5.5);
    const lat = body.latitude === "" || body.latitude === undefined ? null : Number(body.latitude);
    const lon = body.longitude === "" || body.longitude === undefined ? null : Number(body.longitude);
    const radiusKm = body.radius_km === "" || body.radius_km === undefined ? null : Number(body.radius_km);
    const deliveryMode = ["instant", "daily", "weekly"].includes(String(body.delivery_mode || "instant"))
      ? String(body.delivery_mode || "instant")
      : "instant";
    const paused = body.paused === "1" || body.paused === true;

    let error = "";
    if (!email && !phoneE164 && !gateway) error = "Email or phone is required.";
    else if (deliveryMode !== "instant" && !email) error = `${deliveryLabel(deliveryMode)} requires an email address.`;
    else if (email && !isValidEmail(email)) error = "Enter a valid email address.";
    else if (phoneInput && !phoneE164) error = "Enter a valid US phone number.";
    else if (carrier && !CARRIER_GATEWAYS[carrier]) error = "Unsupported SMS carrier.";
    else if (!Number.isFinite(minMag) || minMag < 0 || minMag > 10) error = "Invalid magnitude threshold.";
    else if ((lat !== null || lon !== null || radiusKm !== null) && (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(radiusKm) || radiusKm <= 0)) {
      error = "Location alerts require latitude, longitude, and radius km.";
    }
    if (error) return res.status(400).send(page({ req, sub, token, error }));

    // Saving lat/lon/radius via this form always normalizes back to circle/worldwide
    // and clears any prior polygon/bbox geometry. The polygon picker lives on the
    // create-subscription page only.
    const { rows } = await client.query(
      `
      UPDATE alert_subscriptions
      SET email = $2,
          phone_e164 = $3,
          sms_gateway = $4,
          min_mag = $5,
          latitude = $6,
          longitude = $7,
          radius_km = $8,
          email_enabled = $2 IS NOT NULL,
          sms_enabled = ($3 IS NOT NULL OR $4 IS NOT NULL),
          delivery_mode = $9,
          paused_at = CASE WHEN $10 THEN COALESCE(paused_at, NOW()) ELSE NULL END,
          region_mode = CASE
            WHEN $6 IS NOT NULL AND $7 IS NOT NULL AND $8 IS NOT NULL THEN 'circle'
            ELSE 'worldwide'
          END,
          region_geom = NULL,
          updated_at = NOW()
      WHERE id = $1
      RETURNING *
      `,
      [sub.id, email, phoneE164 || null, gateway, minMag, lat, lon, radiusKm, deliveryMode, paused]
    );
    const updated = rows[0];
    updated.carrier = inferCarrier(updated);
    return res.status(200).send(page({ req, sub: updated, token: updated.manage_token || token, message: "Alert settings saved." }));
  } catch (err) {
    console.error("Manage subscription error:", err);
    const response = errorPage(req, "Management Failed", "We could not load or save this subscription. Try again in a moment.", 500);
    return res.status(response.status).send(response.html);
  } finally {
    if (client) client.release();
  }
};
