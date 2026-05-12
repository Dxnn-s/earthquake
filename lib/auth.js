const crypto = require("crypto");

const COOKIE_NAME = "eq_session";
const SESSION_DAYS = 30;

function parseCookies(req) {
  const header = String(req.headers.cookie || "");
  return Object.fromEntries(
    header.split(";")
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => {
        const idx = part.indexOf("=");
        if (idx === -1) return [part, ""];
        try {
          return [part.slice(0, idx), decodeURIComponent(part.slice(idx + 1))];
        } catch (_) {
          return [part.slice(0, idx), ""];
        }
      })
  );
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || ""));
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.pbkdf2Sync(String(password), salt, 210000, 32, "sha256").toString("hex");
  return `pbkdf2_sha256$210000$${salt}$${derived}`;
}

function verifyPassword(password, stored) {
  try {
    const [kind, roundsText, salt, expected] = String(stored || "").split("$");
    if (kind !== "pbkdf2_sha256" || !salt || !expected) return false;
    const rounds = Number(roundsText) || 210000;
    const actual = crypto.pbkdf2Sync(String(password), salt, rounds, 32, "sha256");
    const expectedBuffer = Buffer.from(expected, "hex");
    return expectedBuffer.length === actual.length && crypto.timingSafeEqual(expectedBuffer, actual);
  } catch (_) {
    return false;
  }
}

function sessionCookie(token) {
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`;
}

function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`;
}

async function ensureAuthSchema(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS user_accounts (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      id UUID PRIMARY KEY,
      account_id UUID NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_user_sessions_account ON user_sessions (account_id, expires_at DESC)`);
  await client.query(`ALTER TABLE alert_subscriptions ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES user_accounts(id) ON DELETE SET NULL`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_alert_subscriptions_account ON alert_subscriptions (account_id, created_at DESC)`);
}

async function createSession(client, accountId) {
  const token = crypto.randomBytes(32).toString("base64url");
  await client.query(
    `
    INSERT INTO user_sessions (id, account_id, token_hash, expires_at)
    VALUES ($1, $2, $3, NOW() + INTERVAL '${SESSION_DAYS} days')
    `,
    [crypto.randomUUID(), accountId, hashToken(token)]
  );
  return token;
}

async function getSessionUser(client, req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const { rows } = await client.query(
    `
    SELECT a.id, a.email, a.created_at
    FROM user_sessions s
    JOIN user_accounts a ON a.id = s.account_id
    WHERE s.token_hash = $1
      AND s.expires_at > NOW()
    LIMIT 1
    `,
    [hashToken(token)]
  );
  return rows[0] || null;
}

async function destroySession(client, req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return;
  await client.query(`DELETE FROM user_sessions WHERE token_hash = $1`, [hashToken(token)]);
}

module.exports = {
  clearSessionCookie,
  createSession,
  destroySession,
  ensureAuthSchema,
  getSessionUser,
  hashPassword,
  isValidEmail,
  sessionCookie,
  verifyPassword,
};
