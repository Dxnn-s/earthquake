const { getPool } = require("../lib/db");
const { getBaseUrl } = require("../lib/http");
const { statusPage } = require("../lib/page");

function baseUrl(req) {
  return getBaseUrl(req);
}

module.exports = async (req, res) => {
  if (!process.env.DATABASE_URL) {
    return res.status(500).send(statusPage({ title: "Setup Needed", message: "DATABASE_URL is not configured.", status: "error", actionUrl: baseUrl(req) }));
  }
  const token = String(req.query.token || "");
  if (!token) return res.status(400).send(statusPage({ title: "Missing Token", message: "This confirmation link is incomplete.", status: "error", actionUrl: baseUrl(req) }));
  const client = await getPool().connect();
  try {
    const result = await client.query(
      `
      UPDATE alert_subscriptions
      SET confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW()
      WHERE confirm_token = $1 AND unsubscribed_at IS NULL
      RETURNING id
      `,
      [token]
    );
    if (!result.rowCount) {
      return res.status(404).send(statusPage({
        title: "Subscription Not Found",
        message: "This subscription may already be unsubscribed, or the confirmation link may be expired.",
        status: "error",
        actionUrl: baseUrl(req),
      }));
    }
    return res.status(200).send(statusPage({
      title: "Alerts Confirmed",
      message: "Your custom earthquake alerts are active. You can return to the dashboard any time to create another subscription.",
      actionUrl: baseUrl(req),
    }));
  } catch (err) {
    console.error("Confirm error:", err);
    if (err.code === "42P01") return res.status(500).send(statusPage({ title: "Setup Needed", message: "Subscription tables are missing. Run the database migration first.", status: "error", actionUrl: baseUrl(req) }));
    return res.status(500).send(statusPage({ title: "Confirmation Failed", message: "We could not confirm this subscription. Try again in a moment.", status: "error", actionUrl: baseUrl(req) }));
  } finally {
    client.release();
  }
};
