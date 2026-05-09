const { getPool } = require("./db");

module.exports = async (req, res) => {
  const token = String(req.query.token || "");
  if (!token) return res.status(400).send("Missing unsubscribe token");
  const client = await getPool().connect();
  try {
    const result = await client.query(
      `
      UPDATE alert_subscriptions
      SET unsubscribed_at = COALESCE(unsubscribed_at, NOW()), updated_at = NOW()
      WHERE unsubscribe_token = $1
      RETURNING id
      `,
      [token]
    );
    if (!result.rowCount) return res.status(404).send("Subscription not found.");
    return res.status(200).send("You have been unsubscribed from earthquake alerts.");
  } catch (err) {
    console.error("Unsubscribe error:", err);
    if (err.code === "42P01") return res.status(500).send("Subscription table is missing. Run the database migration first.");
    return res.status(500).send("Failed to unsubscribe.");
  } finally {
    client.release();
  }
};
