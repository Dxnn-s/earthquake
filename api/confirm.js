const { getPool } = require("./db");

module.exports = async (req, res) => {
  const token = String(req.query.token || "");
  if (!token) return res.status(400).send("Missing confirmation token");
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
    if (!result.rowCount) return res.status(404).send("Subscription not found or already unsubscribed.");
    return res.status(200).send("Earthquake alerts confirmed. You can close this tab.");
  } catch (err) {
    console.error("Confirm error:", err);
    return res.status(500).send("Failed to confirm subscription.");
  } finally {
    client.release();
  }
};
