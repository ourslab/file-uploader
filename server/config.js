// Start-up settings of the server process (port, paths, TLS...). They are read from
// config.json at the repository root (copy config.example.json), and some can be
// overridden by environment variables. Settings that change at run time (authentication
// mode, maintenance, files per page...) are in the database instead: ServerConfig, edited
// on the admin page (/admin/).
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

const defaults = {
  host: "0.0.0.0",
  port: 3000,
  // SQLite database file.
  db_path: "data/file-uploader.sqlite3",
  // Folder that holds the uploaded files: <storage_dir>/files/<tag>/<code>/<name>.
  // The default is where the PHP version kept them.
  storage_dir: "file-uploader",
  // Folder of the Slack archive attachments: <slack_dir>/files/...
  slack_dir: "slack-archiver",
  // Behind a reverse proxy (nginx...): trust X-Forwarded-For / X-Forwarded-Proto /
  // X-Real-IP. Leave false when the server is reached directly, or anyone could fake
  // their IP address.
  trust_proxy: false,
  // HTTPS served by Node itself: { "cert": "path/fullchain.pem", "key": "path/privkey.pem" }.
  tls: null,
  // With tls: also listen on this port and redirect plain HTTP to HTTPS (e.g. 80).
  http_redirect_port: null,
  // Uploads: one request carries at most this many files / bytes (the browser splits
  // larger uploads into several requests).
  max_upload_files: 100,
  max_upload_bytes: 1024 * 1024 * 1024,
  timezone: "Asia/Tokyo",
  // Public URL of the site, for the links in e-mails (e.g. "https://files.example.com").
  app_base_url: "",
  // Saving videos from a URL and converting videos (tools/ffmpeg-video): the folder of
  // yt-dlp when it is not on the PATH, how many such jobs run at once (the others wait;
  // H.265 encoding takes all the CPU), and how many one user may have waiting.
  yt_dlp_dir: "",
  max_jobs: 1,
  max_jobs_per_user: 5,
  // Mail (SMTP; e.g. Resend: host "smtp.resend.com", user "resend", pass = API key).
  // Without a host, mails are written to the log instead of being sent.
  mail: { host: "", port: 587, secure: false, user: "", pass: "", from: "" },
};

// KEY=VALUE lines of .env at the repository root (same names as upcoming-conferences:
// SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM, APP_BASE_URL).
function load_dotenv() {
  let file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) {
    return;
  }
  for (let line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    let m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || m[1] in process.env) {
      continue;
    }
    let v = m[2];
    if (/^(["']).*\1$/.test(v)) {
      v = v.slice(1, -1);
    }
    process.env[m[1]] = v;
  }
}

function load() {
  load_dotenv();
  let file = process.env.FILE_UPLOADER_CONFIG || path.join(ROOT, "config.json");
  let user = {};
  if (fs.existsSync(file)) {
    user = JSON.parse(fs.readFileSync(file, "utf8"));
  }
  let config = Object.assign({}, defaults, user);
  if (process.env.PORT) config.port = parseInt(process.env.PORT, 10);
  if (process.env.HOST) config.host = process.env.HOST;
  if (process.env.DB_PATH) config.db_path = process.env.DB_PATH;
  if (process.env.STORAGE_DIR) config.storage_dir = process.env.STORAGE_DIR;
  config.mail = Object.assign({}, defaults.mail, user.mail || {});
  let env = process.env;
  if (env.SMTP_HOST !== undefined) config.mail.host = env.SMTP_HOST;
  if (env.SMTP_PORT) config.mail.port = parseInt(env.SMTP_PORT, 10);
  if (env.SMTP_SECURE !== undefined) config.mail.secure = env.SMTP_SECURE === "true";
  if (env.SMTP_USER !== undefined) config.mail.user = env.SMTP_USER;
  if (env.SMTP_PASS !== undefined) config.mail.pass = env.SMTP_PASS;
  if (env.MAIL_FROM) config.mail.from = env.MAIL_FROM;
  if (env.APP_BASE_URL) config.app_base_url = env.APP_BASE_URL;
  if (env.YT_DLP_DIR) config.yt_dlp_dir = env.YT_DLP_DIR;
  config.app_base_url = String(config.app_base_url || "").replace(/\/+$/, "");
  config.root = ROOT;
  config.db_path = path.resolve(ROOT, config.db_path);
  config.storage_dir = path.resolve(ROOT, config.storage_dir);
  config.slack_dir = path.resolve(ROOT, config.slack_dir);
  config.yt_dlp_dir = config.yt_dlp_dir ? path.resolve(ROOT, config.yt_dlp_dir) : "";
  return config;
}

const config = load();
process.env.TZ = config.timezone;
module.exports = config;
