// Accounts: applications (approved by an administrator), accounts made by
// administrators, e-mail addresses and the one-time password links sent by mail.
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const config = require("./config");
const { db } = require("./db");
const auth = require("./auth");
const U = require("./util");

const RESET_HOURS = 1;
const INVITE_HOURS = 72;
const MIN_PASSWORD = 8;

function fail(message, status = 400) {
  let e = new Error(message);
  e.status = status;
  throw e;
}
function normalize_email(email) {
  return String(email ?? "").trim().toLowerCase();
}
function valid_email(email) {
  return email.length <= 254 && /^[^\s@"<>(),;:\\]+@[^\s@"<>(),;:\\]+\.[^\s@"<>(),;:\\]+$/.test(email);
}
function user_by_email(email) {
  return db.prepare("SELECT * FROM Users WHERE lower(email) = ?").get(normalize_email(email));
}
// A user name (raw input) for a new account: returns the stored (escaped) form.
function check_new_name(raw) {
  let name = U.safe_str(String(raw ?? "").trim());
  if (name === "" || name == "public" || name == "Unknown" || name.length > 64 || name !== U.safe_tag(raw)) {
    fail("このユーザ名は使えません（/ や \\ は使えません）。");
  }
  if (auth.user_by_name(name)) {
    fail("このユーザ名はすでに使われています。", 409);
  }
  return name;
}
function check_email(raw, except_user_id = 0) {
  let email = normalize_email(raw);
  if (!valid_email(email)) {
    fail("メールアドレスを正しく入力してください。");
  }
  let other = user_by_email(email);
  if (other && other.id != except_user_id) {
    fail("このメールアドレスはすでに登録されています。", 409);
  }
  return email;
}
function check_password(pw, pw2 = undefined) {
  pw = String(pw ?? "");
  if (pw.length < MIN_PASSWORD) {
    fail(`パスワードは${MIN_PASSWORD}文字以上にしてください。`);
  }
  if (pw2 !== undefined && pw !== String(pw2 ?? "")) {
    fail("確認用のパスワードが一致しません。");
  }
  return pw;
}

// ---- applications ----
function submit_application({ name, email, password, password2, message, ip }) {
  name = check_new_name(name);
  email = check_email(email);
  password = check_password(password, password2);
  if (db.prepare("SELECT id FROM Applications WHERE status = 'pending' AND (name = ? OR email = ?)").get(name, email)) {
    fail("同じユーザ名またはメールアドレスの申請がすでに審査中です。", 409);
  }
  let r = db.prepare("INSERT INTO Applications (name, email, password_hash, message, ip) VALUES (?, ?, ?, ?, ?)")
    .run(name, email, auth.hash_password(password), String(message ?? "").trim().slice(0, 1000), ip);
  return db.prepare("SELECT * FROM Applications WHERE id = ?").get(r.lastInsertRowid);
}
function pending_applications() {
  return db.prepare("SELECT * FROM Applications WHERE status = 'pending' ORDER BY id").all();
}
function recent_applications(limit = 20) {
  return db.prepare("SELECT a.*, u.name AS reviewer FROM Applications a LEFT JOIN Users u ON u.id = a.reviewed_by WHERE status != 'pending' ORDER BY reviewed_at DESC LIMIT ?").all(limit);
}
function pending_application(id) {
  let app = db.prepare("SELECT * FROM Applications WHERE id = ?").get(parseInt(id, 10) || 0);
  if (!app) fail("申請が見つかりません。", 404);
  if (app.status !== "pending") fail("この申請はすでに処理されています。");
  return app;
}
function approve_application(id, reviewer_id) {
  let app = pending_application(id);
  // The name or address may have been taken since.
  if (auth.user_by_name(app.name)) fail(`ユーザ名 ${U.unsafe_str(app.name)} はすでに使われているため承認できません。`, 409);
  if (user_by_email(app.email)) fail(`${app.email} はすでに登録されているため承認できません。`, 409);
  let user;
  db.transaction(() => {
    let r = db.prepare("INSERT INTO Users (name, email, password_hash, created_at) VALUES (?, ?, ?, datetime('now', 'localtime'))").run(app.name, app.email, app.password_hash);
    db.prepare("UPDATE Applications SET status = 'approved', reviewed_at = datetime('now', 'localtime'), reviewed_by = ?, password_hash = '' WHERE id = ?").run(reviewer_id, app.id);
    user = auth.user_by_id(r.lastInsertRowid);
  })();
  return { app, user };
}
function reject_application(id, reviewer_id) {
  let app = pending_application(id);
  db.prepare("UPDATE Applications SET status = 'rejected', reviewed_at = datetime('now', 'localtime'), reviewed_by = ?, password_hash = '' WHERE id = ?").run(reviewer_id, app.id);
  return app;
}

// ---- accounts made by administrators ----
function create_user({ name, email, password, is_admin, email_optional = false }) {
  name = check_new_name(name);
  // Without mail (the "simple" login mode) the address may be left out.
  email = email_optional && String(email ?? "").trim() === "" ? null : check_email(email);
  let hash = null;
  if (String(password ?? "") !== "") {
    hash = auth.hash_password(check_password(password));
  }
  let r = db.prepare("INSERT INTO Users (name, email, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, datetime('now', 'localtime'))")
    .run(name, email, hash, is_admin ? 1 : 0);
  return auth.user_by_id(r.lastInsertRowid);
}
function set_email(user_id, raw) {
  let email = check_email(raw, user_id);
  db.prepare("UPDATE Users SET email = ? WHERE id = ?").run(email, user_id);
  return email;
}
// New password: other browsers signed in with the old one must sign in again.
function set_password(user, password, keep_token_hash = null) {
  db.prepare("UPDATE Users SET password_hash = ? WHERE id = ?").run(password ? auth.hash_password(password) : null, user.id);
  db.prepare("UPDATE UserTokens SET authenticated = 0 WHERE user_id = ? AND token_hash != ?").run(user.id, keep_token_hash ?? "");
  db.prepare("DELETE FROM PasswordTokens WHERE user_id = ?").run(user.id);
}

// ---- the startup administrator ----
// At every server start: an administrator with a random user name and password, printed
// to the log (pm2 logs) only. The one of the previous start is removed first (its
// browsers too). The name is used by nobody: no user, pending application, tag, birthday
// or folder under files/ has it.
function name_in_use(name) {
  return !!(auth.user_by_name(name)
    || db.prepare("SELECT id FROM Applications WHERE name = ? AND status = 'pending'").get(name)
    || db.prepare("SELECT id FROM SentFiles WHERE tag = ? LIMIT 1").get(name)
    || db.prepare("SELECT id FROM Birthday WHERE user_name = ? LIMIT 1").get(name)
    || fs.existsSync(path.join(config.storage_dir, "files", name)));
}
function random_name() {
  const letters = "abcdefghijkmnpqrstuvwxyz";
  const chars = letters + "23456789";
  let pick = set => set[crypto.randomInt(set.length)];
  let name = pick(letters);
  for (let i = 0; i < 11; i++) name += pick(chars);
  return name;
}
function remove_user_rows(id) {
  db.prepare("DELETE FROM UserTokens WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM PasswordTokens WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM IP WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM Users WHERE id = ?").run(id);
}
function create_startup_admin() {
  return db.transaction(() => {
    for (let old of db.prepare("SELECT id, name FROM Users WHERE startup_admin = 1").all()) {
      db.prepare("DELETE FROM Birthday WHERE user_name = ?").run(old.name);
      remove_user_rows(old.id);
    }
    let name;
    do {
      name = random_name();
    } while (name_in_use(name));
    let password = crypto.randomBytes(15).toString("base64url");
    db.prepare("INSERT INTO Users (name, password_hash, is_admin, startup_admin, created_at) VALUES (?, ?, 1, 1, datetime('now', 'localtime'))")
      .run(name, auth.hash_password(password));
    return { name, password };
  })();
}

// ---- one-time links ----
function hash_token(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}
function create_token(user, purpose) {
  let hours = purpose == "invite" ? INVITE_HOURS : RESET_HOURS;
  let token = crypto.randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM PasswordTokens WHERE user_id = ? AND used_at IS NULL").run(user.id);
  db.prepare(`INSERT INTO PasswordTokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, datetime('now', 'localtime', '+${hours} hours'))`)
    .run(hash_token(token), user.id, purpose);
  return { token, hours };
}
// A reset was asked for this user in the last minutes (so one address is not flooded).
function token_recently_sent(user, minutes = 2) {
  return !!db.prepare(`SELECT id FROM PasswordTokens WHERE user_id = ? AND created_at > datetime('now', 'localtime', '-${minutes} minutes')`).get(user.id);
}
// The valid token row with its user, or null.
function find_token(token) {
  if (!token || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) {
    return null;
  }
  let row = db.prepare("SELECT * FROM PasswordTokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now', 'localtime')").get(hash_token(token));
  let user = row ? auth.user_by_id(row.user_id) : null;
  return row && user ? { row, user } : null;
}
function use_token(token, password, keep_token_hash) {
  let found = find_token(token);
  if (!found) {
    fail("このリンクは無効か、期限が切れています。もう一度パスワードの再設定を行ってください。");
  }
  check_password(password.password, password.password2);
  set_password(found.user, password.password, keep_token_hash);
  return found.user;
}
function purge_tokens() {
  db.prepare("DELETE FROM PasswordTokens WHERE expires_at < datetime('now', 'localtime', '-7 days')").run();
}

module.exports = {
  MIN_PASSWORD, normalize_email, valid_email, user_by_email, check_new_name, check_email, check_password,
  submit_application, pending_applications, recent_applications, approve_application, reject_application,
  create_user, create_startup_admin, set_email, set_password, create_token, token_recently_sent, find_token, use_token, purge_tokens,
};
