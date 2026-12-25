// SQLite database (node:sqlite, Node's built-in SQLite: no native module to build). The
// tables are those of the PHP/MySQL version (mysql-init.sql), so its data can be imported
// as is (scripts/import-mysql.js). Text values are stored HTML-escaped (util.safe_str),
// as before.
"use strict";
const fs = require("fs");
const path = require("path");
const config = require("./config");
const U = require("./util");

// node:sqlite warns that it is experimental at every start: only that warning is dropped.
function load_sqlite() {
  let emit = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    if (/SQLite is an experimental feature/.test(String(warning && warning.message || warning))) {
      return;
    }
    return emit.call(process, warning, ...rest);
  };
  try {
    return require("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
}
const sqlite = load_sqlite();

// The few calls the code uses, as better-sqlite3 has them: prepare (get / all / run),
// exec, pragma, transaction, backup and close.
function open(file) {
  const raw = new sqlite.DatabaseSync(file);
  let depth = 0;
  return {
    raw,
    prepare: sql => raw.prepare(sql),
    exec: sql => raw.exec(sql),
    pragma: text => raw.exec(`PRAGMA ${text}`),
    // fn runs in one transaction (nested ones as savepoints); an exception rolls it back.
    transaction: fn => (...args) => {
      let level = depth++;
      raw.exec(level ? `SAVEPOINT sp${level}` : "BEGIN");
      try {
        let result = fn(...args);
        raw.exec(level ? `RELEASE sp${level}` : "COMMIT");
        return result;
      } catch (e) {
        raw.exec(level ? `ROLLBACK TO sp${level}; RELEASE sp${level}` : "ROLLBACK");
        throw e;
      } finally {
        depth--;
      }
    },
    // A consistent copy of the database in one file.
    backup: async dest => {
      raw.prepare("VACUUM INTO ?").run(dest);
    },
    close: () => raw.close(),
  };
}

fs.mkdirSync(path.dirname(config.db_path), { recursive: true });
const db = open(config.db_path);
db.pragma("journal_mode = WAL");
db.pragma("busy_timeout = 5000");
db.pragma("foreign_keys = OFF");

db.exec(`
CREATE TABLE IF NOT EXISTS ArchivedData (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT, channel TEXT, text TEXT, name TEXT, data TEXT, date TEXT, time TEXT
);
CREATE TABLE IF NOT EXISTS Backgrounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER, url TEXT, note TEXT
);
CREATE TABLE IF NOT EXISTS Birthday (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_name TEXT, year INTEGER, month INTEGER, day INTEGER, favorite TEXT
);
CREATE TABLE IF NOT EXISTS IP (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  addr TEXT, user_id INTEGER
);
CREATE TABLE IF NOT EXISTS Links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, url TEXT
);
CREATE TABLE IF NOT EXISTS SentFiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, path TEXT, code TEXT, tag TEXT, stt INTEGER, hidden_at TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS SentFiles_code ON SentFiles(code);
CREATE INDEX IF NOT EXISTS SentFiles_tag ON SentFiles(tag, stt);
CREATE INDEX IF NOT EXISTS SentFiles_path ON SentFiles(path);
CREATE TABLE IF NOT EXISTS ServerConfig (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE, value TEXT
);
CREATE TABLE IF NOT EXISTS SlackUsers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT, user_name TEXT, icon_url TEXT
);
CREATE TABLE IF NOT EXISTS SlackArchivedData (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT, channel TEXT, text TEXT, name TEXT, data TEXT,
  date TEXT, time TEXT, thread_ts TEXT
);
CREATE TABLE IF NOT EXISTS Users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT
);
CREATE TABLE IF NOT EXISTS UserTokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  last_used TEXT DEFAULT (datetime('now', 'localtime')),
  last_ip TEXT
);
`);

// Columns added by the Node.js version.
function ensure_column(table, column, decl) {
  let cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}
ensure_column("Users", "password_hash", "TEXT DEFAULT NULL");
ensure_column("Users", "is_admin", "INTEGER NOT NULL DEFAULT 0");
ensure_column("Users", "created_at", "TEXT DEFAULT NULL");
ensure_column("Users", "last_login", "TEXT DEFAULT NULL");
// Required for new accounts (applications, admin); used for password resets.
ensure_column("Users", "email", "TEXT DEFAULT NULL");
// 1 for the administrator made with a random name and password at each server start
// (shown in the log): replaced at the next start.
ensure_column("Users", "startup_admin", "INTEGER NOT NULL DEFAULT 0");
// 1 when the browser signed in with a password (needed for admin rights, and for
// anything in the "password" authentication mode).
ensure_column("UserTokens", "authenticated", "INTEGER NOT NULL DEFAULT 0");
ensure_column("SentFiles", "hidden_at", "TEXT DEFAULT NULL");
// When the content of the file last changed (upload, conversion, LaTeX editor); renaming,
// moving and the trash leave it. The code stays the id of the upload.
ensure_column("SentFiles", "updated_at", "TEXT DEFAULT NULL");
// Records without it (older or imported data) get the time of the file on disk, but not
// one before the upload (files from a ZIP keep the times of the archive).
db.transaction(() => {
  let set = db.prepare("UPDATE SentFiles SET updated_at = ? WHERE id = ?");
  for (let row of db.prepare("SELECT id, path, code FROM SentFiles WHERE updated_at IS NULL").all()) {
    let time = U.code_time(row.code);
    try {
      let on_disk = U.time_stamp(fs.statSync(path.join(config.storage_dir, row.path)).mtime);
      if (time === null || on_disk > time) time = on_disk;
    } catch (e) {}
    if (time !== null) set.run(time, row.id);
  }
})();

// Long jobs (server/jobs.js): saving a video or image from a URL, converting a video.
// The progress of a running job is kept in memory and written here now and then.
db.exec(`
CREATE TABLE IF NOT EXISTS Jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  tag TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued',
  state TEXT NOT NULL DEFAULT '{}',
  message TEXT DEFAULT NULL,
  log TEXT DEFAULT NULL,
  result_file_id INTEGER DEFAULT NULL,
  dismissed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  started_at TEXT DEFAULT NULL,
  finished_at TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS Jobs_user ON Jobs(user_id, status);
`);

// Account applications (/signup): an administrator approves or rejects them.
db.exec(`
CREATE TABLE IF NOT EXISTS Applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  ip TEXT,
  reviewed_at TEXT,
  reviewed_by INTEGER
);
CREATE INDEX IF NOT EXISTS Applications_status ON Applications(status);
-- One-time links sent by mail: "reset" (forgot password) or "invite" (set the first
-- password of an account made by an administrator). Only a hash of the token is kept.
CREATE TABLE IF NOT EXISTS PasswordTokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  purpose TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);
`);
// Messages that every page of the uploader shows among its messages (server/messages.js):
// administrators add and remove them (anybody in the simple mode).
db.exec(`
CREATE TABLE IF NOT EXISTS ServerMessages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'msg',
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
`);
db.prepare("DELETE FROM ServerConfig WHERE name = 'allow_signup'").run();

// Run-time settings (admin page). name -> [default, description, type]
const SETTINGS = {
  auth_mode: ["ip", "How users are identified: \"ip\" = by IP address + browser token (anyone can pick a name), \"password\" = user name and password login. Only with mail (SMTP_HOST): without it, always the simple mode (browser token only)", "select:ip,password"],
  allow_applications: ["1", "Anyone may apply for an account (/signup); an administrator approves it. Off: only administrators create accounts", "bool"],
  public_mode: ["0", "Public mode: everybody sees the public background and nobody is asked for a name", "bool"],
  debug: ["0", "Maintenance mode: only administrators can use the site", "bool"],
  https_only: ["0", "Redirect HTTP to HTTPS", "bool"],
  domain_name: ["", "Domain name of the site", "text"],
  domain_only: ["0", "Redirect any other host name to the domain name", "bool"],
  ip_address: ["", "IP address of the site", "text"],
  ip_only: ["0", "Redirect any other host name to the IP address", "bool"],
  default_background_public: ["/public-background.webp", "Background image of the public mode", "text"],
  files_per_page: ["25", "Files per page", "int"],
  image_extensions: ["png:jpg:jpeg:tif:jfif:heic:bmp:webp:eps:gif", "Image extensions (separated by :)", "text"],
  reload_time: ["10000", "Reload interval of the file list in ms (0: off)", "int"],
  trash_retention_days: ["7", "Days a file stays in the trash", "int"],
  image_size_limit_mb: ["10", "Size limit of the image \"Compress\" conversion in MB", "number"],
};
const insert_setting = db.prepare("INSERT OR IGNORE INTO ServerConfig (name, value) VALUES (?, ?)");
for (let [name, [value]] of Object.entries(SETTINGS)) {
  insert_setting.run(name, value);
}

function setting(name) {
  let row = db.prepare("SELECT value FROM ServerConfig WHERE name = ?").get(name);
  if (row && row.value !== null) {
    return String(row.value);
  }
  return SETTINGS[name] ? SETTINGS[name][0] : "";
}
function setting_int(name) {
  return parseInt(setting(name), 10) || 0;
}
function set_setting(name, value) {
  let r = db.prepare("UPDATE ServerConfig SET value = ? WHERE name = ?").run(String(value), name);
  if (r.changes == 0) {
    db.prepare("INSERT INTO ServerConfig (name, value) VALUES (?, ?)").run(name, String(value));
  }
}

module.exports = { db, setting, setting_int, set_setting, SETTINGS };
