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
};

function load() {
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
  config.root = ROOT;
  config.db_path = path.resolve(ROOT, config.db_path);
  config.storage_dir = path.resolve(ROOT, config.storage_dir);
  config.slack_dir = path.resolve(ROOT, config.slack_dir);
  return config;
}

const config = load();
process.env.TZ = config.timezone;
module.exports = config;
