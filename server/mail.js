// Mail through SMTP with nodemailer, as in upcoming-conferences (Resend's SMTP:
// host smtp.resend.com, user "resend", password = the Resend API key). Without a host
// the mails are written to the log (pm2 logs) instead, for development.
"use strict";
const nodemailer = require("nodemailer");
const config = require("./config");
const { db, setting, setting_int } = require("./db");
const { unsafe_str } = require("./util");

const SITE = "File uploader";
let transporter = null;

function configured() {
  return !!config.mail.host;
}
function get_transporter() {
  if (transporter) {
    return transporter;
  }
  if (!configured()) {
    transporter = {
      sendMail: async options => {
        console.log("[mail:dev] -----");
        console.log(`[mail:dev] To: ${options.to}`);
        console.log(`[mail:dev] Subject: ${options.subject}`);
        console.log(`[mail:dev] ${options.text}`);
        console.log("[mail:dev] -----");
        return { messageId: `dev-${Date.now()}` };
      },
    };
    return transporter;
  }
  transporter = nodemailer.createTransport({
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.secure,
    auth: config.mail.user ? { user: config.mail.user, pass: config.mail.pass } : undefined,
  });
  return transporter;
}
function from() {
  return config.mail.from || `no-reply@${(config.app_base_url.match(/^https?:\/\/([^/:]+)/) || [])[1] || "localhost"}`;
}
async function send(to, subject, lines) {
  let text = lines.concat(["", "---", SITE, config.app_base_url ? `${config.app_base_url}/` : ""]).join("\n").trim() + "\n";
  return get_transporter().sendMail({ from: from(), to, subject: `[${SITE}] ${subject}`, text });
}
// Base URL for links: APP_BASE_URL, else the domain name setting, else the URL the
// request came to (set one of the first two for a public site: the Host header of a
// request is chosen by the client).
function base_url(req) {
  if (config.app_base_url) {
    return config.app_base_url;
  }
  if (setting("domain_name")) {
    return `${setting_int("https_only") ? "https" : "http"}://${setting("domain_name")}`;
  }
  return `${req.protocol}://${req.get("host")}`;
}
function admin_emails() {
  return db.prepare("SELECT email FROM Users WHERE is_admin = 1 AND email IS NOT NULL AND email != ''").all().map(r => r.email);
}

// ---- the mails ----
function application_submitted(req, app) {
  let admins = admin_emails();
  if (admins.length == 0) {
    console.warn("[mail] No administrator has an e-mail address; the application notice is only logged.");
  }
  return send(admins.join(", ") || from(), "新しいアカウント申請", [
    "新しいアカウント申請が届きました。",
    "",
    `ユーザ名: ${unsafe_str(app.name)}`,
    `メール: ${app.email}`,
    `メッセージ: ${app.message || "(なし)"}`,
    "",
    `承認・却下は管理者ページで: ${base_url(req)}/admin/#applications`,
  ]);
}
function application_received(req, app) {
  return send(app.email, "アカウント申請を受け付けました", [
    `${unsafe_str(app.name)} 様`,
    "",
    "アカウントの申請を受け付けました。管理者が承認すると、このアドレスにお知らせします。",
    "心当たりがない場合は、このメールを無視してください。",
  ]);
}
function application_approved(req, app) {
  return send(app.email, "アカウントが承認されました", [
    `${unsafe_str(app.name)} 様`,
    "",
    "アカウント申請が承認されました。申請時に設定したパスワードでログインできます。",
    "",
    `ユーザ名: ${unsafe_str(app.name)}`,
    `ログイン: ${base_url(req)}/login`,
  ]);
}
function application_rejected(req, app) {
  return send(app.email, "アカウント申請について", [
    `${unsafe_str(app.name)} 様`,
    "",
    "申し訳ありませんが、アカウント申請は承認されませんでした。",
    "ご不明な点は管理者にお問い合わせください。",
  ]);
}
function password_reset(req, user, url, hours) {
  return send(user.email, "パスワードの再設定", [
    `${unsafe_str(user.name)} 様`,
    "",
    "パスワードの再設定を受け付けました。次のリンクから新しいパスワードを設定してください。",
    `（${hours} 時間有効・1 回限り）`,
    "",
    url,
    "",
    "心当たりがない場合は、このメールを無視してください。パスワードは変わりません。",
  ]);
}
function account_invite(req, user, url, hours) {
  return send(user.email, "アカウントが作成されました", [
    `${unsafe_str(user.name)} 様`,
    "",
    "管理者があなたのアカウントを作成しました。次のリンクからパスワードを設定してください。",
    `（${hours} 時間有効・1 回限り）`,
    "",
    `ユーザ名: ${unsafe_str(user.name)}`,
    url,
  ]);
}
function test_mail(req, to) {
  return send(to, "テストメール", ["メールの設定は正しく動いています。", "", `送信元サーバ: ${base_url(req)}`]);
}

module.exports = {
  configured, base_url, application_submitted, application_received, application_approved,
  application_rejected, password_reset, account_invite, test_mail,
};
