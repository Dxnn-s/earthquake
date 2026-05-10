function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function statusPage({ title, message, status = "ok", actionUrl = "/", actionText = "Back to dashboard" }) {
  const color = status === "ok" ? "#2563eb" : "#dc2626";
  return `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${escapeHtml(title)}</title>
    </head>
    <body style="margin:0;background:#f0f4f8;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1a2744;">
      <main style="min-height:100vh;display:grid;place-items:center;padding:24px;">
        <section style="max-width:560px;background:#fff;border:1px solid #c5d2e6;border-radius:10px;padding:28px;box-shadow:0 10px 30px rgba(26,39,68,.08);">
          <div style="height:4px;width:56px;background:${color};border-radius:999px;margin-bottom:18px;"></div>
          <h1 style="font-size:26px;margin:0 0 10px;">${escapeHtml(title)}</h1>
          <p style="font-size:16px;line-height:1.55;color:#4a5e80;margin:0 0 22px;">${escapeHtml(message)}</p>
          <a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:${color};color:white;text-decoration:none;padding:11px 16px;border-radius:8px;font-weight:700;">${escapeHtml(actionText)}</a>
        </section>
      </main>
    </body>
  </html>`;
}

module.exports = { statusPage };
