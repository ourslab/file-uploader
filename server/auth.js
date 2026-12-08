// Who is this? Without mail (SMTP_HOST empty) always the "simple" mode; with mail, one of
// two modes chosen by the setting auth_mode (admin page):
//
// "simple" (no mail): the browser token (cookie) alone. A browser without one bound to a
//   user is "public" until a name is entered in the profile dialog; any name can be
//   entered (a new one makes the user). No passwords, except the startup administrator's
//   (printed to the log), which signs in at /login for the admin page.
//
// "ip" (as the PHP version):
//   1. A browser token (cookie, one per browser) bound to a user name.
//   2. Without one: the user name last used from this IP address. The browser's token
//      is then bound to that name, so it keeps it even when others share the address.
//   3. Neither: treated as "public" internally, and asked to set a name (unset).
//   Anyone can pick the name of a user without a password. Users with a password (all
//   accounts made since e-mail addresses are required) sign in once per browser.
//
// "password": the browser token must have been signed in with a user name and password
//   (/login). Everything else asks to sign in.
//
// Several tokens (browsers) can belong to one user. Only a hash of each token is stored.
"use strict";
const crypto = require("crypto");
const { db, setting } = require("./db");
const config = require("./config");

const COOKIE = "fu_token";

function client_ip(req) {
  let ip = "";
  if (config.trust_proxy) {
    ip = req.get("x-real-ip") || String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  }
  if (!ip) {
    ip = req.socket.remoteAddress || "";
  }
  ip = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
  return ip.replace(/[^0-9A-Fa-f.:]/g, "");
}
function token_hash(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function parse_cookies(req) {
  let out = {};
  for (let part of String(req.headers.cookie || "").split(";")) {
    let i = part.indexOf("=");
    if (i > 0) {
      let k = part.slice(0, i).trim();
      try {
        out[k] = decodeURIComponent(part.slice(i + 1).trim());
      } catch (e) {
        out[k] = part.slice(i + 1).trim();
      }
    }
  }
  return out;
}
function is_secure(req) {
  return req.secure || (config.trust_proxy && String(req.get("x-forwarded-proto") || "").split(",")[0].trim() == "https");
}

// ---- passwords (scrypt) ----
function hash_password(password) {
  let salt = crypto.randomBytes(16);
  let key = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("hex")}$${key.toString("hex")}`;
}
function verify_password(password, stored) {
  if (!stored) {
    return false;
  }
  let [scheme, n, salt, key] = String(stored).split("$");
  if (scheme !== "scrypt" || !salt || !key) {
    return false;
  }
  let expected = Buffer.from(key, "hex");
  let got = crypto.scryptSync(String(password), Buffer.from(salt, "hex"), expected.length, { N: parseInt(n, 10), r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, got);
}

// ---- tokens ----
function token_row(hash) {
  return db.prepare("SELECT * FROM UserTokens WHERE token_hash = ?").get(hash);
}
// Bind this browser's token to a user ID (insert or update). authenticated: signed in
// with the password of that user.
function token_bind(hash, id, ip, authenticated = 0) {
  if (token_row(hash)) {
    db.prepare("UPDATE UserTokens SET user_id = ?, authenticated = ?, last_used = datetime('now', 'localtime'), last_ip = ? WHERE token_hash = ?").run(id, authenticated ? 1 : 0, ip, hash);
  } else {
    db.prepare("INSERT INTO UserTokens (token_hash, user_id, last_ip, authenticated) VALUES (?, ?, ?, ?)").run(hash, id, ip, authenticated ? 1 : 0);
  }
}
// The user name last used from this address.
function ip_remember(ip, id) {
  let row = db.prepare("SELECT id FROM IP WHERE addr = ?").get(ip);
  if (!row) {
    db.prepare("INSERT INTO IP (addr, user_id) VALUES (?, ?)").run(ip, id);
  } else {
    db.prepare("UPDATE IP SET user_id = ? WHERE addr = ? AND user_id != ?").run(id, ip, id);
  }
}
function user_by_id(id) {
  id = parseInt(id, 10);
  return id > 0 ? db.prepare("SELECT * FROM Users WHERE id = ?").get(id) : undefined;
}
function user_by_name(name) {
  return db.prepare("SELECT * FROM Users WHERE name = ?").get(name);
}

// The mode in effect: "simple" without mail, else the setting auth_mode.
function auth_mode() {
  if (!config.mail.host) {
    return "simple";
  }
  return setting("auth_mode") == "password" ? "password" : "ip";
}

// Fills req.auth: { mode, ip, token_hash, user_id, user_name, user_unset, authenticated, admin, user }
function identify(req, res) {
  let mode = auth_mode();
  let ip = client_ip(req);
  let cookies = parse_cookies(req);
  let token = cookies[COOKIE] || "";
  let had_cookie = /^[0-9a-f]{64}$/.test(token);
  if (!had_cookie) {
    token = crypto.randomBytes(32).toString("hex");
  }
  // Renewed on every page view (browsers keep cookies for at most about 400 days).
  if (!("ajax" in req.query) || !had_cookie) {
    res.cookie(COOKIE, token, {
      maxAge: 400 * 24 * 3600 * 1000,
      path: "/",
      secure: is_secure(req),
      httpOnly: true,
      sameSite: "lax",
    });
  }
  let hash = token_hash(token);
  let auth = { mode, ip, token_hash: hash, user_id: -1, user_name: "public", user_unset: true, authenticated: false, admin: false, user: null };
  let row = token_row(hash);
  let user = row ? user_by_id(row.user_id) : null;
  // A user with a password is only this browser's user after signing in as them,
  // in both modes (in the "ip" mode, users without a password are known by name).
  // In the "simple" mode the token is enough (the startup administrator still needs its
  // password).
  let ok = row && user && (row.authenticated
    || (mode == "ip" && !user.password_hash)
    || (mode == "simple" && !user.startup_admin));
  if (ok) {
    auth.user = user;
    auth.authenticated = !!row.authenticated;
    db.prepare("UPDATE UserTokens SET last_used = datetime('now', 'localtime'), last_ip = ? WHERE id = ?").run(ip, row.id);
    if (mode == "ip") {
      ip_remember(ip, user.id);
    }
  } else if (mode == "ip") {
    let by_ip = db.prepare("SELECT user_id FROM IP WHERE addr = ?").get(ip);
    let u = by_ip ? user_by_id(by_ip.user_id) : null;
    if (u && !u.password_hash) {
      auth.user = u;
      token_bind(hash, u.id, ip, 0);
    }
  }
  if (auth.user) {
    auth.user_id = auth.user.id;
    auth.user_name = auth.user.name;
    auth.user_unset = false;
    auth.admin = auth.authenticated && !!auth.user.is_admin;
  }
  req.auth = auth;
  return auth;
}

// Sign this browser in as user (password checked by the caller).
function sign_in(req, user) {
  token_bind(req.auth.token_hash, user.id, req.auth.ip, 1);
  db.prepare("UPDATE Users SET last_login = datetime('now', 'localtime') WHERE id = ?").run(user.id);
  if (req.auth.mode == "ip") {
    ip_remember(req.auth.ip, user.id);
  }
}
// Sign out: in the password mode the browser forgets the user; in the other modes it
// keeps the name but loses the admin rights (the startup administrator's name too).
function sign_out(req) {
  if (req.auth.mode == "password" || (req.auth.user && req.auth.user.startup_admin)) {
    db.prepare("DELETE FROM UserTokens WHERE token_hash = ?").run(req.auth.token_hash);
  } else {
    db.prepare("UPDATE UserTokens SET authenticated = 0 WHERE token_hash = ?").run(req.auth.token_hash);
  }
}

// Simple brute force protection for /login: per IP address.
const failures = new Map();
function login_blocked(ip) {
  let f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60 * 1000) {
    failures.delete(ip);
    return false;
  }
  return f.count >= 10;
}
function login_failed(ip) {
  let f = failures.get(ip);
  if (!f || Date.now() - f.first > 15 * 60 * 1000) {
    f = { first: Date.now(), count: 0 };
    failures.set(ip, f);
  }
  f.count++;
}
function login_succeeded(ip) {
  failures.delete(ip);
}

module.exports = {
  auth_mode, identify, sign_in, sign_out, hash_password, verify_password, token_bind, ip_remember,
  user_by_id, user_by_name, client_ip, is_secure, login_blocked, login_failed, login_succeeded,
};
