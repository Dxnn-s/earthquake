const nodemailer = require("nodemailer");

function hasSmtpConfig() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_PORT && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT || 587) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function actionEmailHtml({ title, intro, buttonText, buttonUrl, secondaryText }) {
  return `<!doctype html>
  <html>
    <body style="margin:0;background:#f0f4f8;font-family:Arial,sans-serif;color:#1a2744;">
      <div style="max-width:560px;margin:0 auto;padding:28px 16px;">
        <div style="background:#ffffff;border:1px solid #c5d2e6;border-radius:10px;padding:24px;">
          <h1 style="font-size:22px;margin:0 0 10px;">${escapeHtml(title)}</h1>
          <p style="font-size:15px;line-height:1.5;margin:0 0 18px;color:#4a5e80;">${escapeHtml(intro)}</p>
          <p style="margin:24px 0;">
            <a href="${escapeHtml(buttonUrl)}" style="background:#2563eb;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;display:inline-block;">
              ${escapeHtml(buttonText)}
            </a>
          </p>
          <p style="font-size:12px;line-height:1.5;color:#4a5e80;margin:18px 0 0;">${escapeHtml(secondaryText || "If the button does not work, copy and paste the link below into your browser:")}</p>
          <p style="font-size:12px;line-height:1.5;word-break:break-all;color:#2563eb;margin:8px 0 0;">${escapeHtml(buttonUrl)}</p>
        </div>
      </div>
    </body>
  </html>`;
}

async function sendMail({ to, subject, text, html }) {
  if (!hasSmtpConfig() || !to) return false;
  await getTransporter().sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
    html,
  });
  return true;
}

module.exports = { actionEmailHtml, hasSmtpConfig, sendMail };
