// Login / sign-up / logout and the admin page (/admin/): server settings, users,
// browsers and a database backup. Replaces phpMyAdmin.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const config = require("./config");
const { db, setting, set_setting, SETTINGS } = require("./db");
const auth = require("./auth");
const U = require("./util");
const C = require("./conversions");
const { h, safe_str, unsafe_str } = U;

function local_next(next) {
  next = String(next || "");
  return /^\/(?![\/\\])/.test(next) ? next : "/file-uploader/";
}
function layout(title, body, cls = "") {
  return `<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${h(title)}</title>
    <link rel="icon" href="/favicon.ico">
    <link rel="stylesheet" href="/admin/admin.css">
  </head>
  <body class="${cls}">
${body}
  </body>
</html>`;
}

// ---- login ----
function login_page(req, res, error = "", status = 200) {
  let a = req.auth;
  let next = local_next(req.query.next || (req.body && req.body.next));
  let signup = a.mode == "password" && setting("allow_signup") == "1";
  let lead = a.mode == "password"
    ? "ユーザ名とパスワードでログインしてください。"
    : "管理者としてログインします（ファイルの共有にログインは不要です）。";
  res.status(status).type("html").send(layout("Login - File uploader", `
    <main class="auth-page">
      <form class="auth-card" method="POST" action="/login">
        <img class="logo" src="/file-uploader/logo.png" alt="File uploader">
        <h1>ログイン</h1>
        <p class="lead">${lead}</p>
        ${error ? `<p class="flash error" role="alert">${h(error)}</p>` : ""}
        <input type="hidden" name="next" value="${h(next)}">
        <label class="field"><span>ユーザ名</span>
          <input type="text" name="name" autocomplete="username" required autofocus value="${h(req.body && req.body.name || "")}">
        </label>
        <label class="field"><span>パスワード</span>
          <input type="password" name="password" autocomplete="current-password" required>
        </label>
        <button type="submit" class="btn btn-primary btn-block">ログイン</button>
        ${signup ? `<p class="alt">アカウントがない場合は <a href="/signup?next=${h(encodeURIComponent(next))}">新規登録</a></p>` : ""}
        ${a.mode == "ip" ? `<p class="alt"><a href="${h(next)}">戻る</a></p>` : ""}
      </form>
    </main>`, "auth"));
}
function login_post(req, res) {
  let a = req.auth;
  if (auth.login_blocked(a.ip)) {
    return login_page(req, res, "ログインの失敗が多すぎます。しばらくしてからもう一度お試しください。", 429);
  }
  let name = safe_str(String(req.body.name || "").trim());
  let user = name ? auth.user_by_name(name) : null;
  if (!user || !auth.verify_password(String(req.body.password || ""), user.password_hash)) {
    auth.login_failed(a.ip);
    return login_page(req, res, "ユーザ名またはパスワードが違います。", 401);
  }
  auth.login_succeeded(a.ip);
  auth.sign_in(req, user);
  res.redirect(303, local_next(req.body.next));
}
function signup_page(req, res, error = "", status = 200) {
  let next = local_next(req.query.next || (req.body && req.body.next));
  res.status(status).type("html").send(layout("Sign up - File uploader", `
    <main class="auth-page">
      <form class="auth-card" method="POST" action="/signup">
        <img class="logo" src="/file-uploader/logo.png" alt="File uploader">
        <h1>新規登録</h1>
        <p class="lead">名前はアップロードしたファイルのタグにもなります。</p>
        ${error ? `<p class="flash error" role="alert">${h(error)}</p>` : ""}
        <input type="hidden" name="next" value="${h(next)}">
        <label class="field"><span>ユーザ名</span>
          <input type="text" name="name" maxlength="64" autocomplete="username" required autofocus value="${h(req.body && req.body.name || "")}">
          <small>スペースは _ になります。</small>
        </label>
        <label class="field"><span>パスワード</span>
          <input type="password" name="password" minlength="8" autocomplete="new-password" required>
          <small>8文字以上</small>
        </label>
        <label class="field"><span>パスワード（確認）</span>
          <input type="password" name="password2" minlength="8" autocomplete="new-password" required>
        </label>
        <button type="submit" class="btn btn-primary btn-block">登録してログイン</button>
        <p class="alt"><a href="/login?next=${h(encodeURIComponent(next))}">ログインに戻る</a></p>
      </form>
    </main>`, "auth"));
}
function signup_allowed(req) {
  return req.auth.mode == "password" && setting("allow_signup") == "1";
}
// Checks a new user name (raw input) and returns [escaped name, error].
function check_new_name(raw) {
  let name = safe_str(String(raw || "").trim());
  if (name === "" || name == "public" || name == "Unknown" || name.length > 64 || name !== U.safe_tag(raw)) {
    return [null, "このユーザ名は使えません（/ や \\ は使えません）。"];
  }
  if (auth.user_by_name(name)) {
    return [null, "このユーザ名はすでに使われています。"];
  }
  return [name, null];
}
function signup_post(req, res) {
  if (!signup_allowed(req)) {
    return res.redirect(303, "/login");
  }
  let a = req.auth;
  if (auth.login_blocked(a.ip)) {
    return signup_page(req, res, "しばらくしてからもう一度お試しください。", 429);
  }
  let [name, error] = check_new_name(req.body.name);
  let pw = String(req.body.password || "");
  if (!error && pw.length < 8) error = "パスワードは8文字以上にしてください。";
  if (!error && pw !== String(req.body.password2 || "")) error = "確認用のパスワードが一致しません。";
  if (error) {
    auth.login_failed(a.ip);
    return signup_page(req, res, error, 400);
  }
  let r = db.prepare("INSERT INTO Users (name, password_hash, created_at) VALUES (?, ?, datetime('now', 'localtime'))").run(name, auth.hash_password(pw));
  auth.sign_in(req, auth.user_by_id(r.lastInsertRowid));
  res.redirect(303, local_next(req.body.next));
}
function logout_post(req, res) {
  auth.sign_out(req);
  res.redirect(303, req.auth.mode == "password" ? "/login" : "/file-uploader/");
}

// ---- admin ----
function require_admin(req, res, next) {
  if (req.auth.admin) {
    return next();
  }
  if (!req.auth.authenticated) {
    return res.redirect(302, "/login?next=" + encodeURIComponent(req.originalUrl));
  }
  res.status(403).type("html").send(layout("Forbidden", `<main class="auth-page"><div class="auth-card"><h1>権限がありません</h1><p class="lead">管理者のアカウントでログインしてください。</p><form method="POST" action="/logout"><button class="btn btn-block">ログアウト</button></form></div></main>`, "auth"));
}
function back(res, msg, error = false) {
  res.redirect(303, `/admin/?${error ? "error" : "ok"}=${encodeURIComponent(msg)}`);
}
function dir_size(dir) {
  let total = 0, count = 0;
  let walk = d => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (let e of entries) {
      let p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        try {
          total += fs.statSync(p).size;
          count++;
        } catch (err) {}
      }
    }
  };
  walk(dir);
  return { total, count };
}
let size_cache = null;
function storage_stats() {
  if (!size_cache || Date.now() - size_cache.at > 5 * 60 * 1000) {
    size_cache = Object.assign({ at: Date.now() }, dir_size(path.join(config.storage_dir, "files")));
  }
  return size_cache;
}
function fmt_bytes(n) {
  let units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function admin_page(req, res) {
  let a = req.auth;
  let flash = "";
  if (req.query.ok) flash = `<p class="flash ok" role="status">${h(req.query.ok)}</p>`;
  if (req.query.error) flash = `<p class="flash error" role="alert">${h(req.query.error)}</p>`;
  let mode = setting("auth_mode");

  // Settings
  let settings_rows = "";
  for (let [name, [def, desc, type]] of Object.entries(SETTINGS)) {
    let value = setting(name);
    let control;
    if (type == "bool") {
      control = `<input type="hidden" name="${name}" value="0"><input type="checkbox" name="${name}" value="1"${value == "1" ? " checked" : ""}>`;
    } else if (type.startsWith("select:")) {
      control = `<select name="${name}">` + type.slice(7).split(",").map(o => `<option value="${o}"${o == value ? " selected" : ""}>${o}</option>`).join("") + "</select>";
    } else if (type == "int" || type == "number") {
      control = `<input type="number" name="${name}" value="${h(value)}" step="${type == "int" ? 1 : "any"}">`;
    } else {
      control = `<input type="text" name="${name}" value="${h(value)}">`;
    }
    settings_rows += `<div class="setting"><div class="name">${name}</div><div class="control">${control}<span class="desc">${h(desc)}</span></div></div>`;
  }
  // Other rows of ServerConfig (from the PHP version, or added by hand).
  let extra = db.prepare("SELECT name, value FROM ServerConfig ORDER BY id").all().filter(r => !SETTINGS[r.name]);
  for (let r of extra) {
    settings_rows += `<div class="setting"><div class="name">${h(r.name)}</div><div class="control"><input type="text" name="${h(r.name)}" value="${h(r.value)}"><span class="desc">(other setting)</span></div></div>`;
  }

  // Users
  let users = db.prepare(`SELECT u.*,
      (SELECT COUNT(*) FROM UserTokens t WHERE t.user_id = u.id) AS browsers,
      (SELECT COUNT(*) FROM SentFiles f WHERE f.tag = u.name AND f.stt = 1) AS files
    FROM Users u ORDER BY u.name COLLATE NOCASE`).all();
  let without_pw = users.filter(u => !u.password_hash).length;
  let user_rows = users.map(u => {
    let me = u.id == a.user_id;
    let name_js = h(JSON.stringify(unsafe_str(u.name)));
    return `<tr>
      <td class="num">${u.id}</td>
      <td><a href="/file-uploader/?tag=${h(encodeURIComponent(unsafe_str(u.name)))}" target="_blank">${u.name}</a>${me ? ' <span class="badge">you</span>' : ""}</td>
      <td>${u.is_admin ? '<span class="badge admin">admin</span>' : ""} ${u.password_hash ? '<span class="badge ok">password</span>' : '<span class="badge">no password</span>'}</td>
      <td class="num">${u.files}</td>
      <td class="num">${u.browsers}</td>
      <td class="mono">${h(u.last_login || "")}</td>
      <td><div class="actions">
        <button type="button" class="btn btn-small" onclick="open_dialog('password', ${u.id}, ${name_js})">Password</button>
        <button type="button" class="btn btn-small" onclick="open_dialog('rename', ${u.id}, ${name_js})">Rename</button>
        ${me ? "" : `<form method="POST" action="/admin/users/${u.id}/admin"><input type="hidden" name="value" value="${u.is_admin ? 0 : 1}"><button class="btn btn-small">${u.is_admin ? "Remove admin" : "Make admin"}</button></form>`}
        <form method="POST" action="/admin/users/${u.id}/signout" onsubmit="return confirm('Sign out every browser of this user?')"><button class="btn btn-small">Sign out</button></form>
        ${me ? "" : `<form method="POST" action="/admin/users/${u.id}/delete" onsubmit="return confirm('Delete the user ' + ${name_js} + '? Their files stay under the tag of the same name.')"><button class="btn btn-small btn-danger">Delete</button></form>`}
      </div></td>
    </tr>`;
  }).join("");

  // Browsers
  let tokens = db.prepare(`SELECT t.*, u.name FROM UserTokens t LEFT JOIN Users u ON u.id = t.user_id ORDER BY t.last_used DESC LIMIT 300`).all();
  let token_rows = tokens.map(t => `<tr>
      <td class="num">${t.id}</td><td>${t.name ?? '<span class="muted">(deleted)</span>'}</td>
      <td>${t.authenticated ? '<span class="badge ok">signed in</span>' : '<span class="badge">name only</span>'}</td>
      <td class="mono">${h(t.last_ip || "")}</td><td class="mono">${h(t.created_at || "")}</td><td class="mono">${h(t.last_used || "")}</td>
      <td><div class="actions"><form method="POST" action="/admin/tokens/${t.id}/delete"><button class="btn btn-small btn-danger">Forget</button></form></div></td>
    </tr>`).join("");
  let ips = db.prepare("SELECT i.*, u.name FROM IP i LEFT JOIN Users u ON u.id = i.user_id ORDER BY i.addr").all();
  let ip_rows = ips.map(i => `<tr>
      <td class="mono">${h(i.addr)}</td><td>${i.name ?? '<span class="muted">(deleted)</span>'}</td>
      <td><div class="actions"><form method="POST" action="/admin/ips/${i.id}/delete"><button class="btn btn-small btn-danger">Forget</button></form></div></td>
    </tr>`).join("");

  let stats = storage_stats();
  let db_size = (() => {
    try {
      return fs.statSync(config.db_path).size;
    } catch (e) {
      return 0;
    }
  })();
  let files_total = db.prepare("SELECT COUNT(*) n FROM SentFiles WHERE stt = 1").get().n;
  let trash_total = db.prepare("SELECT COUNT(*) n FROM SentFiles WHERE stt = 0").get().n;

  res.set("Cache-Control", "no-store");
  res.type("html").send(layout("Admin - File uploader", `
    <header class="admin-top">
      <a href="/file-uploader/"><img src="/file-uploader/logo.png" alt="File uploader"></a>
      <nav>
        <a href="#settings">Settings</a>
        <a href="#users">Users</a>
        <a href="#browsers">Browsers</a>
        <a href="#system">System</a>
      </nav>
      <span class="who">${a.user_name} (admin)</span>
      <form method="POST" action="/logout"><button class="btn btn-small">Logout</button></form>
    </header>
    <main class="admin-main">
      ${flash}
      <section class="card" id="settings">
        <h2>Server settings</h2>
        <p class="lead">Changes take effect immediately. Current login mode: <b>${mode == "password" ? "user name + password" : "IP address + browser"}</b>.
        ${mode == "ip" && without_pw > 0 ? `Before switching to <code>password</code>, set a password for the users who need to sign in (${without_pw} users have none).` : ""}</p>
        <form method="POST" action="/admin/settings">
          <div class="settings">${settings_rows}</div>
          <div class="form-actions"><button type="submit" class="btn btn-primary">Save settings</button></div>
        </form>
      </section>

      <section class="card" id="users">
        <h2>Users</h2>
        <p class="lead">A user's name is also the tag of their files. Administrators must sign in with a password.</p>
        <form class="inline-form" method="POST" action="/admin/users">
          <label class="field"><span>New user name</span><input type="text" name="name" maxlength="64" required></label>
          <label class="field"><span>Password</span><input type="password" name="password" autocomplete="new-password" placeholder="optional in IP mode"></label>
          <label class="check"><input type="checkbox" name="is_admin" value="1"> admin</label>
          <button type="submit" class="btn btn-primary">Add user</button>
        </form>
        <div class="table-wrap"><table>
          <thead><tr><th>#</th><th>Name</th><th>Account</th><th>Files</th><th>Browsers</th><th>Last login</th><th></th></tr></thead>
          <tbody>${user_rows}</tbody>
        </table></div>
      </section>

      <section class="card" id="browsers">
        <h2>Browsers</h2>
        <p class="lead">Browsers (cookies) and the user they belong to; in the IP mode also the last user of each IP address. "Forget" makes the browser or address unknown again.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>#</th><th>User</th><th>State</th><th>Last IP</th><th>First seen</th><th>Last used</th><th></th></tr></thead>
          <tbody>${token_rows}</tbody>
        </table></div>
        <h3 style="margin:20px 0 8px">IP addresses</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>Address</th><th>User</th><th></th></tr></thead>
          <tbody>${ip_rows}</tbody>
        </table></div>
      </section>

      <section class="card" id="system">
        <h2>System</h2>
        <div class="table-wrap"><table><tbody>
          <tr><th>Database</th><td class="mono">${h(config.db_path)} (${fmt_bytes(db_size)})</td></tr>
          <tr><th>Storage</th><td class="mono">${h(path.join(config.storage_dir, "files"))} (${stats.count} files, ${fmt_bytes(stats.total)})</td></tr>
          <tr><th>Files</th><td>${files_total} active, ${trash_total} in the trash</td></tr>
          <tr><th>Node.js</th><td class="mono">${h(process.version)} · ${h(os.hostname())} · up ${Math.floor(process.uptime() / 3600)} h</td></tr>
        </tbody></table></div>
        <div class="form-actions"><a class="btn" href="/admin/backup">Download database backup</a></div>
      </section>
    </main>

    <dialog id="dlg-password">
      <form method="POST" id="form-password">
        <h3>Password of <span class="dlg-name"></span></h3>
        <label class="field"><span>New password</span><input type="password" name="password" autocomplete="new-password"><small>Leave empty to remove the password.</small></label>
        <div class="form-actions"><button type="button" class="btn" onclick="this.closest('dialog').close()">Cancel</button><button class="btn btn-primary">Save</button></div>
      </form>
    </dialog>
    <dialog id="dlg-rename">
      <form method="POST" id="form-rename">
        <h3>Rename <span class="dlg-name"></span></h3>
        <label class="field"><span>New name</span><input type="text" name="name" maxlength="64" required><small>Their tag, files and birthday move to the new name.</small></label>
        <div class="form-actions"><button type="button" class="btn" onclick="this.closest('dialog').close()">Cancel</button><button class="btn btn-primary">Rename</button></div>
      </form>
    </dialog>
    <script>
      function open_dialog(kind, id, name) {
        let dlg = document.getElementById("dlg-" + kind);
        dlg.querySelector(".dlg-name").textContent = name;
        let form = dlg.querySelector("form");
        form.action = "/admin/users/" + id + "/" + kind;
        form.reset();
        if (kind == "rename") form.elements.name.value = name;
        dlg.showModal();
      }
    </script>`));
}

function save_settings(req, res) {
  let body = req.body || {};
  for (let name of Object.keys(body)) {
    let v = body[name];
    if (Array.isArray(v)) v = v[v.length - 1];
    let def = SETTINGS[name];
    if (!def && !db.prepare("SELECT id FROM ServerConfig WHERE name = ?").get(name)) {
      continue;
    }
    let type = def ? def[2] : "text";
    v = String(v ?? "");
    if (type == "bool") v = v == "1" ? "1" : "0";
    if (type == "int") v = String(parseInt(v, 10) || 0);
    if (type == "number") v = String(parseFloat(v) || 0);
    if (type.startsWith("select:") && !type.slice(7).split(",").includes(v)) continue;
    set_setting(name, v);
  }
  // The admin who switched to the password mode must still be able to get in.
  if (setting("auth_mode") == "password" && !req.auth.user.password_hash) {
    set_setting("auth_mode", "ip");
    return back(res, "Set your own password before switching to the password mode.", true);
  }
  back(res, "Settings saved.");
}
function create_user(req, res) {
  let [name, error] = check_new_name(req.body.name);
  if (error) return back(res, error, true);
  let pw = String(req.body.password || "");
  db.prepare("INSERT INTO Users (name, password_hash, is_admin, created_at) VALUES (?, ?, ?, datetime('now', 'localtime'))")
    .run(name, pw ? auth.hash_password(pw) : null, req.body.is_admin == "1" ? 1 : 0);
  back(res, `User ${unsafe_str(name)} added.`);
}
function user_or_back(req, res) {
  let u = auth.user_by_id(req.params.id);
  if (!u) back(res, "The user is not found.", true);
  return u;
}
function set_password(req, res) {
  let u = user_or_back(req, res);
  if (!u) return;
  let pw = String(req.body.password || "");
  if (!pw && u.id == req.auth.user_id) {
    return back(res, "You cannot remove your own password.", true);
  }
  db.prepare("UPDATE Users SET password_hash = ? WHERE id = ?").run(pw ? auth.hash_password(pw) : null, u.id);
  // Other browsers signed in with the old password must sign in again.
  db.prepare("UPDATE UserTokens SET authenticated = 0 WHERE user_id = ? AND token_hash != ?").run(u.id, req.auth.token_hash);
  if (setting("auth_mode") == "password") {
    db.prepare("DELETE FROM UserTokens WHERE user_id = ? AND token_hash != ?").run(u.id, req.auth.token_hash);
  }
  back(res, pw ? `Password of ${unsafe_str(u.name)} set.` : `Password of ${unsafe_str(u.name)} removed.`);
}
function set_admin(req, res) {
  let u = user_or_back(req, res);
  if (!u) return;
  if (u.id == req.auth.user_id) return back(res, "You cannot change your own admin rights.", true);
  let value = req.body.value == "1" ? 1 : 0;
  if (value && !u.password_hash) {
    return back(res, `Set a password for ${unsafe_str(u.name)} first: administrators sign in with a password.`, true);
  }
  db.prepare("UPDATE Users SET is_admin = ? WHERE id = ?").run(value, u.id);
  back(res, `${unsafe_str(u.name)} is ${value ? "now an administrator" : "no longer an administrator"}.`);
}
function sign_out_user(req, res) {
  let u = user_or_back(req, res);
  if (!u) return;
  db.prepare("DELETE FROM UserTokens WHERE user_id = ? AND token_hash != ?").run(u.id, req.auth.token_hash);
  db.prepare("DELETE FROM IP WHERE user_id = ?").run(u.id);
  back(res, `Every browser of ${unsafe_str(u.name)} was signed out.`);
}
function delete_user(req, res) {
  let u = user_or_back(req, res);
  if (!u) return;
  if (u.id == req.auth.user_id) return back(res, "You cannot delete yourself.", true);
  db.transaction(() => {
    db.prepare("DELETE FROM UserTokens WHERE user_id = ?").run(u.id);
    db.prepare("DELETE FROM IP WHERE user_id = ?").run(u.id);
    db.prepare("DELETE FROM Birthday WHERE user_name = ?").run(u.name);
    db.prepare("DELETE FROM Users WHERE id = ?").run(u.id);
  })();
  back(res, `User ${unsafe_str(u.name)} deleted. Their files are still under the tag ${unsafe_str(u.name)}.`);
}
// Rename a user: their tag (files/<name>/ and the records) and birthday move along.
function rename_user(req, res) {
  let u = user_or_back(req, res);
  if (!u) return;
  let [name, error] = check_new_name(req.body.name);
  if (error) return back(res, error, true);
  if (db.prepare("SELECT id FROM SentFiles WHERE tag = ? LIMIT 1").get(name)) {
    return back(res, `There are already files with the tag ${unsafe_str(name)}; choose another name.`, true);
  }
  let from_dir = path.join(config.storage_dir, "files", u.name);
  let to_dir = path.join(config.storage_dir, "files", name);
  if (fs.existsSync(to_dir)) {
    return back(res, `The folder files/${unsafe_str(name)} already exists; choose another name.`, true);
  }
  if (fs.existsSync(from_dir)) {
    fs.renameSync(from_dir, to_dir);
  }
  let old_prefix = `files/${u.name}/`;
  db.transaction(() => {
    db.prepare("UPDATE SentFiles SET tag = ? WHERE tag = ?").run(name, u.name);
    db.prepare("UPDATE SentFiles SET path = ? || substr(path, ?) WHERE substr(path, 1, ?) = ?").run(`files/${name}/`, old_prefix.length + 1, old_prefix.length, old_prefix);
    db.prepare("UPDATE Birthday SET user_name = ? WHERE user_name = ?").run(name, u.name);
    db.prepare("UPDATE Users SET name = ? WHERE id = ?").run(name, u.id);
  })();
  back(res, `${unsafe_str(u.name)} is now ${unsafe_str(name)}.`);
}
function delete_token(req, res) {
  db.prepare("DELETE FROM UserTokens WHERE id = ? AND token_hash != ?").run(parseInt(req.params.id, 10) || 0, req.auth.token_hash);
  back(res, "The browser was forgotten.");
}
function delete_ip(req, res) {
  db.prepare("DELETE FROM IP WHERE id = ?").run(parseInt(req.params.id, 10) || 0);
  back(res, "The address was forgotten.");
}
async function backup(req, res) {
  let tmp = path.join(os.tmpdir(), `file-uploader-backup-${process.pid}-${Date.now()}.sqlite3`);
  try {
    await db.backup(tmp);
    res.download(tmp, `file-uploader-${U.now_code()}.sqlite3`, () => fs.rm(tmp, { force: true }, () => {}));
  } catch (e) {
    fs.rm(tmp, { force: true }, () => {});
    back(res, `Backup failed: ${e.message}`, true);
  }
}

module.exports = {
  login_page, login_post, signup_page, signup_post, signup_allowed, logout_post, layout,
  require_admin, admin_page, save_settings, create_user, set_password, set_admin, sign_out_user,
  delete_user, rename_user, delete_token, delete_ip, backup,
};
