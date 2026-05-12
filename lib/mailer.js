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

function linkRow(label, url) {
  if (!url) return "";
  return `
    <tr>
      <td style="padding:8px 0;color:#64748b;font-size:12px;font-weight:700;width:96px;">${escapeHtml(label)}</td>
      <td style="padding:8px 0;">
        <a href="${escapeHtml(url)}" style="color:#2563eb;font-size:12px;line-height:1.5;word-break:break-all;text-decoration:none;">${escapeHtml(url)}</a>
      </td>
    </tr>`;
}

function detailCard(item) {
  return `
    <td width="50%" style="padding:6px;">
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px;min-height:58px;">
        <div style="color:#64748b;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0;">${escapeHtml(item.label)}</div>
        <div style="color:#0f172a;font-size:16px;font-weight:900;line-height:1.25;margin-top:6px;">${escapeHtml(item.value ?? "-")}</div>
      </div>
    </td>`;
}

function chunkDetails(details) {
  const filtered = details.filter(item => item && item.label);
  const rows = [];
  for (let i = 0; i < filtered.length; i += 2) {
    rows.push(`
      <tr>
        ${detailCard(filtered[i])}
        ${filtered[i + 1] ? detailCard(filtered[i + 1]) : '<td width="50%" style="padding:6px;"></td>'}
      </tr>`);
  }
  return rows.join("");
}

function actionEmailHtml({
  title,
  intro,
  buttonText,
  buttonUrl,
  secondaryText,
  secondaryButtonText,
  secondaryButtonUrl,
  footerLinks = [],
  details = [],
}) {
  const detailRows = chunkDetails(details);
  const fallbackLinks = [
    { label: buttonText || "Primary", url: buttonUrl },
    ...(secondaryButtonUrl ? [{ label: secondaryButtonText || "Manage", url: secondaryButtonUrl }] : []),
    ...footerLinks,
  ];
  return `<!doctype html>
  <html lang="en">
    <body style="margin:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
      <div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(intro)}</div>
      <div style="max-width:640px;margin:0 auto;padding:30px 16px;">
        <div style="background:#0f172a;border-radius:16px 16px 0 0;padding:24px 26px;border:1px solid #1e293b;border-bottom:0;">
          <div style="display:inline-block;background:#0f766e;color:#ccfbf1;border-radius:999px;padding:6px 10px;font-size:11px;font-weight:900;text-transform:uppercase;letter-spacing:0;">GUIEP Earthquake Alerts</div>
          <h1 style="color:#ffffff;font-size:28px;line-height:1.15;margin:14px 0 0;">${escapeHtml(title)}</h1>
          <p style="color:#cbd5e1;font-size:14px;line-height:1.55;margin:12px 0 0;">${escapeHtml(intro)}</p>
        </div>
        <div style="background:#ffffff;border:1px solid #cbd5e1;border-top:0;border-radius:0 0 16px 16px;padding:24px;">
          ${detailRows ? `
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:0 0 20px;">
              <tbody>${detailRows}</tbody>
            </table>
          ` : ""}
          <div style="background:#f1f5f9;border:1px solid #e2e8f0;border-radius:14px;padding:16px;margin:4px 0 18px;">
            <div style="font-size:13px;line-height:1.5;color:#475569;margin:0 0 14px;">${escapeHtml(secondaryText || "Use the buttons below to manage this alert.")}</div>
            <a href="${escapeHtml(buttonUrl)}" style="background:#2563eb;color:#ffffff;text-decoration:none;padding:13px 18px;border-radius:10px;font-weight:900;display:inline-block;">
              ${escapeHtml(buttonText)}
            </a>
            ${secondaryButtonUrl ? `
              <a href="${escapeHtml(secondaryButtonUrl)}" style="background:#ffffff;color:#2563eb;text-decoration:none;padding:12px 16px;border-radius:10px;border:1px solid #bfdbfe;font-weight:900;display:inline-block;margin-left:8px;margin-top:8px;">
                ${escapeHtml(secondaryButtonText || "Manage")}
              </a>
            ` : ""}
          </div>
          <p style="font-size:12px;line-height:1.5;color:#64748b;margin:18px 0 8px;">If a button does not work, use one of the links below.</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border-top:1px solid #e2e8f0;margin-top:18px;padding-top:8px;">
            <tbody>${fallbackLinks.map(item => linkRow(item.label, item.url)).join("")}</tbody>
          </table>
          <p style="font-size:11px;line-height:1.5;color:#94a3b8;margin:20px 0 0;">You received this because someone created an earthquake alert subscription with this contact method.</p>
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
