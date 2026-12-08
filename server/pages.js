// Login, account application, password reset and the admin page (/admin/): server
// settings, applications, users, browsers and a database backup. Replaces phpMyAdmin.
//
// Accounts are only made by an administrator, or by applying (/signup) and being
// approved by an administrator. Every new account has an e-mail address, which is
// used for the password reset links (/forgot -> /reset).
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const config = require("./config");
const { db, setting, set_setting, SETTINGS } = require("./db");
const auth = require("./auth");
const accounts = require("./accounts");
const mail = require("./mail");
const jobs = require("./jobs");
const U = require("./util");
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
// A small card page (login, application, reset).
function card(res, status, title, inner) {
  res.status(status).set("Cache-Control", "no-store").type("html").send(layout(`${title} - File uploader`, `
    <main class="auth-page">
      <div class="auth-card">
        <a href="/file-uploader/"><img class="logo" src="/file-uploader/logo.png" alt="File uploader"></a>
        ${inner}
      </div>
    </main>`, "auth"));
}
function flash(msg, kind = "error") {
  return msg ? `<p class="flash ${kind}" role="${kind == "error" ? "alert" : "status"}">${h(msg)}</p>` : "";
}
function applications_open() {
  return mail.configured() && setting("allow_applications") == "1";
}
function mail_error(e) {
  console.error(new Date().toISOString(), "[mail] sending failed:", e && e.message ? e.message : e);
}

// ---- login ----
function login_page(req, res, error = "", status = 200, notice = "") {
  let a = req.auth;
  let next = local_next(req.query.next || (req.body && req.body.next));
  let name = (req.body && req.body.name) || req.query.name || "";
  if (!notice && req.query.reset == "1") notice = "パスワードを変更しました。新しいパスワードでログインしてください。";
  let lead = a.mode == "password"
    ? "ユーザ名（またはメールアドレス）とパスワードでログインしてください。"
    : "ユーザ名（またはメールアドレス）とパスワードでログインしてください。一度ログインしたブラウザは次から自動で認識されます。";
  let links = [`<a href="/forgot">パスワードを忘れた場合</a>`];
  if (applications_open()) links.push(`<a href="/signup">アカウントを申請</a>`);
  let label = "ユーザ名またはメールアドレス";
  if (a.mode == "simple") {
    // Without mail, users are known by their browser; only the startup administrator
    // signs in.
    lead = "管理者ページ用のログインです。サーバの起動時にログ（pm2 logs）に表示されるユーザ名とパスワードを入力してください。";
    links = [`<a href="/file-uploader/">ファイルアップローダに戻る</a>`];
    label = "ユーザ名";
    if (!req.query.next && !(req.body && req.body.next)) next = "/admin/";
  }
  card(res, status, "Login", `
    <form method="POST" action="/login">
      <h1>ログイン</h1>
      <p class="lead">${lead}</p>
      ${flash(error)}${flash(notice, "ok")}
      <input type="hidden" name="next" value="${h(next)}">
      <label class="field"><span>${label}</span>
        <input type="text" name="name" autocomplete="username" required autofocus value="${h(name)}">
      </label>
      <label class="field"><span>パスワード</span>
        <input type="password" name="password" autocomplete="current-password" required>
      </label>
      <button type="submit" class="btn btn-primary btn-block">ログイン</button>
      <p class="alt">${links.join(" · ")}</p>
    </form>`);
}
function login_post(req, res) {
  let a = req.auth;
  if (auth.login_blocked(a.ip)) {
    return login_page(req, res, "ログインの失敗が多すぎます。しばらくしてからもう一度お試しください。", 429);
  }
  let input = String(req.body.name || "").trim();
  let user = input.includes("@") ? accounts.user_by_email(input) : null;
  user = user || (input ? auth.user_by_name(safe_str(input)) : null);
  // Without mail, only the startup administrator has a password to sign in with.
  if (user && a.mode == "simple" && !user.startup_admin) {
    user = null;
  }
  if (!user || !auth.verify_password(String(req.body.password || ""), user.password_hash)) {
    auth.login_failed(a.ip);
    return login_page(req, res, "ユーザ名またはパスワードが違います。", 401);
  }
  auth.login_succeeded(a.ip);
  auth.sign_in(req, user);
  res.redirect(303, local_next(req.body.next));
}
function logout_post(req, res) {
  auth.sign_out(req);
  res.redirect(303, req.auth.mode == "password" ? "/login" : "/file-uploader/");
}

// ---- account application ----
function signup_page(req, res, error = "", status = 200) {
  if (!applications_open()) {
    return card(res, 200, "Sign up", `
      <h1>アカウントの作成</h1>
      <p class="lead">アカウントは管理者が作成します。管理者にお問い合わせください。</p>
      <p class="alt"><a href="/login">ログインに戻る</a></p>`);
  }
  let b = req.body || {};
  card(res, status, "Sign up", `
    <form method="POST" action="/signup">
      <h1>アカウントの申請</h1>
      <p class="lead">管理者が承認すると、メールでお知らせします。名前はアップロードしたファイルのタグにもなります。</p>
      ${flash(error)}
      <label class="field"><span>ユーザ名</span>
        <input type="text" name="name" maxlength="64" autocomplete="username" required autofocus value="${h(b.name || "")}">
        <small>スペースは _ になります。</small>
      </label>
      <label class="field"><span>メールアドレス</span>
        <input type="email" name="email" maxlength="254" autocomplete="email" required value="${h(b.email || "")}">
        <small>承認のお知らせとパスワードの再設定に使います。</small>
      </label>
      <label class="field"><span>パスワード</span>
        <input type="password" name="password" minlength="${accounts.MIN_PASSWORD}" autocomplete="new-password" required>
        <small>${accounts.MIN_PASSWORD}文字以上</small>
      </label>
      <label class="field"><span>パスワード（確認）</span>
        <input type="password" name="password2" minlength="${accounts.MIN_PASSWORD}" autocomplete="new-password" required>
      </label>
      <label class="field"><span>管理者へのメッセージ（任意）</span>
        <textarea name="message" rows="3" maxlength="1000" placeholder="所属や用途など">${h(b.message || "")}</textarea>
      </label>
      <button type="submit" class="btn btn-primary btn-block">申請する</button>
      <p class="alt"><a href="/login">ログインに戻る</a></p>
    </form>`);
}
function signup_post(req, res) {
  if (!applications_open()) {
    return signup_page(req, res);
  }
  let a = req.auth;
  if (auth.login_blocked(a.ip)) {
    return signup_page(req, res, "しばらくしてからもう一度お試しください。", 429);
  }
  let app;
  try {
    app = accounts.submit_application(Object.assign({}, req.body, { ip: a.ip }));
  } catch (e) {
    if (!e.status) throw e;
    auth.login_failed(a.ip);
    return signup_page(req, res, e.message, e.status);
  }
  // Counts like a failed login, so one address cannot send many applications.
  auth.login_failed(a.ip);
  mail.application_submitted(req, app).catch(mail_error);
  mail.application_received(req, app).catch(mail_error);
  card(res, 200, "Sign up", `
    <h1>申請を受け付けました</h1>
    <p class="lead">管理者が承認すると ${h(app.email)} にお知らせします。承認後、申請したユーザ名とパスワードでログインできます。</p>
    <p class="alt"><a href="/login">ログイン画面へ</a></p>`);
}

// ---- forgot / reset password ----
function forgot_page(req, res, error = "", status = 200) {
  card(res, status, "Forgot password", `
    <form method="POST" action="/forgot">
      <h1>パスワードの再設定</h1>
      <p class="lead">登録したメールアドレス（またはユーザ名）を入力してください。再設定用のリンクをメールで送ります。</p>
      ${flash(error)}
      <label class="field"><span>メールアドレスまたはユーザ名</span>
        <input type="text" name="email" autocomplete="email" required autofocus>
      </label>
      <button type="submit" class="btn btn-primary btn-block">再設定メールを送る</button>
      <p class="alt"><a href="/login">ログインに戻る</a></p>
    </form>`);
}
async function forgot_post(req, res) {
  let a = req.auth;
  if (auth.login_blocked(a.ip)) {
    return forgot_page(req, res, "しばらくしてからもう一度お試しください。", 429);
  }
  auth.login_failed(a.ip);
  let input = String(req.body.email || "").trim();
  let user = input.includes("@") ? accounts.user_by_email(input) : (input ? auth.user_by_name(safe_str(input)) : null);
  if (user && user.email && !accounts.token_recently_sent(user)) {
    let { token, hours } = accounts.create_token(user, "reset");
    let url = `${mail.base_url(req)}/reset?token=${token}`;
    mail.password_reset(req, user, url, hours).catch(mail_error);
  }
  // The same answer whether or not the account exists.
  card(res, 200, "Forgot password", `
    <h1>メールを確認してください</h1>
    <p class="lead">登録されているアカウントであれば、再設定用のリンクを登録メールアドレスに送りました。リンクの有効期限は 1 時間です。</p>
    <p class="lead">メールが届かない場合は、メールアドレスが登録されていない可能性があります。管理者にお問い合わせください。</p>
    <p class="alt"><a href="/login">ログインに戻る</a></p>`);
}
function reset_page(req, res, error = "", status = 200) {
  let token = String(req.query.token || (req.body && req.body.token) || "");
  let found = accounts.find_token(token);
  if (!found) {
    return card(res, 400, "Reset password", `
      <h1>リンクが無効です</h1>
      <p class="lead">このリンクは無効か、期限が切れているか、すでに使われています。</p>
      <p class="alt"><a href="/forgot">もう一度再設定する</a> · <a href="/login">ログイン</a></p>`);
  }
  let invite = found.row.purpose == "invite";
  card(res, status, "Reset password", `
    <form method="POST" action="/reset">
      <h1>${invite ? "パスワードの設定" : "新しいパスワード"}</h1>
      <p class="lead">${invite ? "アカウントのパスワードを設定してください。" : "新しいパスワードを設定してください。"}</p>
      ${flash(error)}
      <input type="hidden" name="token" value="${h(token)}">
      <label class="field"><span>ユーザ名</span>
        <input type="text" value="${h(unsafe_str(found.user.name))}" autocomplete="username" readonly>
      </label>
      <label class="field"><span>パスワード</span>
        <input type="password" name="password" minlength="${accounts.MIN_PASSWORD}" autocomplete="new-password" required autofocus>
        <small>${accounts.MIN_PASSWORD}文字以上</small>
      </label>
      <label class="field"><span>パスワード（確認）</span>
        <input type="password" name="password2" minlength="${accounts.MIN_PASSWORD}" autocomplete="new-password" required>
      </label>
      <button type="submit" class="btn btn-primary btn-block">設定してログイン</button>
    </form>`);
}
function reset_post(req, res) {
  let user;
  try {
    user = accounts.use_token(String(req.body.token || ""), req.body, req.auth.token_hash);
  } catch (e) {
    if (!e.status) throw e;
    return reset_page(req, res, e.message, e.status);
  }
  if (setting("auth_mode") == "password") {
    db.prepare("DELETE FROM UserTokens WHERE user_id = ? AND token_hash != ?").run(user.id, req.auth.token_hash);
  }
  auth.sign_in(req, auth.user_by_id(user.id));
  res.redirect(303, "/file-uploader/");
}

// ---- admin ----
function require_admin(req, res, next) {
  if (req.auth.admin) {
    return next();
  }
  if (!req.auth.authenticated) {
    return res.redirect(302, "/login?next=" + encodeURIComponent(req.originalUrl));
  }
  card(res, 403, "Forbidden", `<h1>権限がありません</h1><p class="lead">管理者のアカウントでログインしてください。</p><form method="POST" action="/logout"><button class="btn btn-block">ログアウト</button></form>`);
}
function back(res, msg, error = false, anchor = "") {
  res.redirect(303, `/admin/?${error ? "error" : "ok"}=${encodeURIComponent(msg)}${anchor ? "#" + anchor : ""}`);
}
// Run fn; a thrown 4xx error goes back to the admin page as a message.
function guarded(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e.status && e.status < 500) {
        return back(res, e.message, true);
      }
      next(e);
    }
  };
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
  let note = "";
  if (req.query.ok) note = flash(req.query.ok, "ok");
  if (req.query.error) note = flash(req.query.error);
  let mode = a.mode;
  let simple = mode == "simple";
  let me = auth.user_by_id(a.user_id);
  if (simple) {
    note += flash("メール（SMTP_HOST）が未設定なので簡易認証です。ユーザはブラウザごとの識別だけで、名前を入力すれば使えます（申請・パスワード・メールは使いません）。管理者ページには、サーバ起動時にログに出る管理者でログインします。", "ok");
  } else if (me.startup_admin) {
    note += flash("このアカウント（起動時の管理者）はサーバを再起動すると消えます。普段使う管理者は Users で作成するか、既存のユーザに管理者権限を付けてください。", "ok");
  } else if (!me.email) {
    note += flash("あなたのアカウントにメールアドレスがありません。申請の通知とパスワードの再設定に使うので、Users の Email から登録してください。");
  }

  // Settings
  let settings_rows = "";
  for (let [name, [, desc, type]] of Object.entries(SETTINGS)) {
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
  for (let r of db.prepare("SELECT name, value FROM ServerConfig ORDER BY id").all().filter(r => !SETTINGS[r.name])) {
    settings_rows += `<div class="setting"><div class="name">${h(r.name)}</div><div class="control"><input type="text" name="${h(r.name)}" value="${h(r.value)}"><span class="desc">(other setting)</span></div></div>`;
  }

  // Applications
  let pending = accounts.pending_applications();
  let app_rows = pending.map(p => `<tr>
      <td>${p.name}</td><td class="mono">${h(p.email)}</td><td class="msg">${h(p.message || "")}</td>
      <td class="mono">${h(p.created_at)}<br><span class="muted">${h(p.ip || "")}</span></td>
      <td><div class="actions">
        <form method="POST" action="/admin/applications/${p.id}/approve"><button class="btn btn-small btn-primary">Approve</button></form>
        <form method="POST" action="/admin/applications/${p.id}/reject" onsubmit="return confirm('Reject this application? The applicant is told by mail.')"><button class="btn btn-small btn-danger">Reject</button></form>
      </div></td>
    </tr>`).join("");
  let recent = accounts.recent_applications().map(p => `<tr>
      <td>${p.name}</td><td class="mono">${h(p.email)}</td>
      <td>${p.status == "approved" ? '<span class="badge ok">approved</span>' : '<span class="badge">rejected</span>'}</td>
      <td class="mono">${h(p.reviewed_at || "")}</td><td>${p.reviewer ?? ""}</td>
    </tr>`).join("");

  // Users
  let users = db.prepare(`SELECT u.*,
      (SELECT COUNT(*) FROM UserTokens t WHERE t.user_id = u.id) AS browsers,
      (SELECT COUNT(*) FROM SentFiles f WHERE f.tag = u.name AND f.stt = 1) AS files
    FROM Users u ORDER BY u.name COLLATE NOCASE`).all();
  let without_pw = users.filter(u => !u.password_hash).length;
  let without_email = users.filter(u => !u.email && !u.startup_admin).length;
  let user_rows = users.map(u => {
    let mine = u.id == a.user_id;
    let name_js = h(JSON.stringify(unsafe_str(u.name)));
    let email_js = h(JSON.stringify(u.email || ""));
    if (u.startup_admin) {
      return `<tr>
      <td class="num">${u.id}</td>
      <td>${u.name}${mine ? ' <span class="badge">you</span>' : ""}</td>
      <td class="muted">-</td>
      <td><span class="badge admin">admin</span> <span class="badge">startup (until restart)</span></td>
      <td class="num">-</td>
      <td class="num">${u.browsers}</td>
      <td class="mono">${h(u.last_login || "")}</td>
      <td><div class="actions">
        <form method="POST" action="/admin/users/${u.id}/signout" onsubmit="return confirm('Sign out every browser of this user?')"><button class="btn btn-small">Sign out</button></form>
        ${mine ? "" : `<form method="POST" action="/admin/users/${u.id}/delete" onsubmit="return confirm('Delete the startup administrator ' + ${name_js} + '?')"><button class="btn btn-small btn-danger">Delete</button></form>`}
      </div></td>
    </tr>`;
    }
    return `<tr>
      <td class="num">${u.id}</td>
      <td><a href="/file-uploader/?tag=${h(encodeURIComponent(unsafe_str(u.name)))}" target="_blank">${u.name}</a>${mine ? ' <span class="badge">you</span>' : ""}</td>
      <td class="mono">${u.email ? h(u.email) : '<span class="badge warn">no email</span>'}</td>
      <td>${u.is_admin ? '<span class="badge admin">admin</span>' : ""} ${u.password_hash ? '<span class="badge ok">password</span>' : '<span class="badge">no password</span>'}</td>
      <td class="num">${u.files}</td>
      <td class="num">${u.browsers}</td>
      <td class="mono">${h(u.last_login || "")}</td>
      <td><div class="actions">
        <button type="button" class="btn btn-small" onclick="open_dialog('email', ${u.id}, ${name_js}, ${email_js})">Email</button>
        ${u.email && !simple ? `<form method="POST" action="/admin/users/${u.id}/reset-mail" onsubmit="return confirm('Send a password reset link to ' + ${email_js} + '?')"><button class="btn btn-small">Reset mail</button></form>` : ""}
        ${simple ? "" : `<button type="button" class="btn btn-small" onclick="open_dialog('password', ${u.id}, ${name_js})">Password</button>`}
        <button type="button" class="btn btn-small" onclick="open_dialog('rename', ${u.id}, ${name_js})">Rename</button>
        ${mine || simple ? "" : `<form method="POST" action="/admin/users/${u.id}/admin"><input type="hidden" name="value" value="${u.is_admin ? 0 : 1}"><button class="btn btn-small">${u.is_admin ? "Remove admin" : "Make admin"}</button></form>`}
        <form method="POST" action="/admin/users/${u.id}/signout" onsubmit="return confirm('Sign out every browser of this user?')"><button class="btn btn-small">Sign out</button></form>
        ${mine ? "" : `<form method="POST" action="/admin/users/${u.id}/delete" onsubmit="return confirm('Delete the user ' + ${name_js} + '? Their files stay under the tag of the same name.')"><button class="btn btn-small btn-danger">Delete</button></form>`}
      </div></td>
    </tr>`;
  }).join("");

  // Browsers
  let tokens = db.prepare("SELECT t.*, u.name FROM UserTokens t LEFT JOIN Users u ON u.id = t.user_id ORDER BY t.last_used DESC LIMIT 300").all();
  let token_rows = tokens.map(t => `<tr>
      <td class="num">${t.id}</td><td>${t.name ?? '<span class="muted">(deleted)</span>'}</td>
      <td>${t.authenticated ? '<span class="badge ok">signed in</span>' : '<span class="badge">name only</span>'}</td>
      <td class="mono">${h(t.last_ip || "")}</td><td class="mono">${h(t.created_at || "")}</td><td class="mono">${h(t.last_used || "")}</td>
      <td><div class="actions"><form method="POST" action="/admin/tokens/${t.id}/delete"><button class="btn btn-small btn-danger">Forget</button></form></div></td>
    </tr>`).join("");
  let ip_rows = db.prepare("SELECT i.*, u.name FROM IP i LEFT JOIN Users u ON u.id = i.user_id ORDER BY i.addr").all().map(i => `<tr>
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
  let mail_state = mail.configured()
    ? `SMTP ${h(config.mail.host)}:${config.mail.port} · from ${h(config.mail.from || "(default)")}`
    : '<span class="badge warn">not configured</span> (SMTP_HOST is empty): simple login mode, no mails';
  let base_state = config.app_base_url ? h(config.app_base_url)
    : (setting("domain_name") ? `${h(mail.base_url(req))} <span class="muted">(from domain_name; set APP_BASE_URL to be sure)</span>` : '<span class="badge warn">not set</span> links in mails use the address of each request: set APP_BASE_URL');

  let job_rows = jobs.recent_jobs(20).map(j => `<tr>
      <td class="num">${j.id}</td><td>${j.user_name ?? ""}</td><td>${h(j.kind)}</td>
      <td class="mono msg">${h(j.title ? `${j.title} (${j.source})` : j.source)}</td>
      <td>${j.status == "running" ? `<span class="badge admin">running ${Math.floor(j.progress * 100)}%</span>`
        : j.status == "done" ? '<span class="badge ok">done</span>'
        : j.status == "failed" ? `<span class="badge warn" title="${h(j.message)}">failed</span>`
        : `<span class="badge">${h(j.status)}</span>`}</td>
      <td class="mono">${h(j.started_at || j.created_at || "")}</td>
      <td class="num">${j.elapsed ? `${Math.floor(j.elapsed / 60)}m${j.elapsed % 60}s` : ""}</td>
    </tr>`).join("");

  res.set("Cache-Control", "no-store");
  res.type("html").send(layout("Admin - File uploader", `
    <header class="admin-top">
      <a href="/file-uploader/"><img src="/file-uploader/logo.png" alt="File uploader"></a>
      <nav>
        <a href="#settings">Settings</a>
        ${simple ? "" : `<a href="#applications">Applications${pending.length ? ` <span class="badge admin">${pending.length}</span>` : ""}</a>`}
        <a href="#users">Users</a>
        <a href="#browsers">Browsers</a>
        <a href="#system">System</a>
      </nav>
      <span class="who">${a.user_name} (admin)</span>
      <form method="POST" action="/logout"><button class="btn btn-small">Logout</button></form>
    </header>
    <main class="admin-main">
      ${note}
      <section class="card" id="settings">
        <h2>Server settings</h2>
        <p class="lead">Changes take effect immediately. Current login mode: <b>${simple ? "simple (browser only; no mail)" : mode == "password" ? "user name + password" : "IP address + browser"}</b>.
        ${simple ? "Mail is not configured (SMTP_HOST), so <code>auth_mode</code> and <code>allow_applications</code> have no effect." : ""}
        ${mode == "ip" && without_pw > 0 ? `Before switching to <code>password</code>, give the users who need to sign in a password or send them a reset mail (${without_pw} users have no password).` : ""}</p>
        <form method="POST" action="/admin/settings">
          <div class="settings">${settings_rows}</div>
          <div class="form-actions"><button type="submit" class="btn btn-primary">Save settings</button></div>
        </form>
      </section>

      ${simple ? "" : `<section class="card" id="applications">
        <h2>Account applications</h2>
        <p class="lead">${applications_open() ? "Anyone can apply at <a href=\"/signup\" target=\"_blank\">/signup</a>; administrators with an e-mail address are told by mail." : "Applications are closed (allow_applications is off): only administrators create accounts."} Approving creates the account with the password the applicant chose and tells them by mail.</p>
        ${pending.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Message</th><th>Applied</th><th></th></tr></thead>
          <tbody>${app_rows}</tbody>
        </table></div>` : '<p class="muted">No applications waiting.</p>'}
        ${recent ? `<details class="history"><summary>Recently handled</summary><div class="table-wrap"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Result</th><th>When</th><th>By</th></tr></thead>
          <tbody>${recent}</tbody>
        </table></div></details>` : ""}
      </section>`}

      <section class="card" id="users">
        <h2>Users</h2>
        ${simple ? `<p class="lead">A user's name is also the tag of their files. Users are made when a browser enters a new name; they can also be added here.</p>
        <form class="inline-form" method="POST" action="/admin/users">
          <label class="field"><span>New user name</span><input type="text" name="name" maxlength="64" required></label>
          <label class="field"><span>Email (optional)</span><input type="email" name="email" maxlength="254"></label>
          <button type="submit" class="btn btn-primary">Add user</button>
        </form>` : `<p class="lead">A user's name is also the tag of their files. Administrators must sign in with a password.
        Without a password, the new user gets a mail with a link to set one (valid ${72} hours).
        ${without_email ? `${without_email} users have no e-mail address: they cannot reset their password by themselves.` : ""}</p>
        <form class="inline-form" method="POST" action="/admin/users">
          <label class="field"><span>New user name</span><input type="text" name="name" maxlength="64" required></label>
          <label class="field"><span>Email</span><input type="email" name="email" maxlength="254" required></label>
          <label class="field"><span>Password</span><input type="password" name="password" autocomplete="new-password" placeholder="empty: send a setup link"></label>
          <label class="check"><input type="checkbox" name="is_admin" value="1"> admin</label>
          <button type="submit" class="btn btn-primary">Add user</button>
        </form>`}
        <div class="table-wrap"><table>
          <thead><tr><th>#</th><th>Name</th><th>Email</th><th>Account</th><th>Files</th><th>Browsers</th><th>Last login</th><th></th></tr></thead>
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
          <tr><th>Mail</th><td>${mail_state}</td></tr>
          <tr><th>Site URL</th><td>${base_state}</td></tr>
          <tr><th>Database</th><td class="mono">${h(config.db_path)} (${fmt_bytes(db_size)})</td></tr>
          <tr><th>Storage</th><td class="mono">${h(path.join(config.storage_dir, "files"))} (${stats.count} files, ${fmt_bytes(stats.total)})</td></tr>
          <tr><th>Files</th><td>${files_total} active, ${trash_total} in the trash</td></tr>
          <tr><th>Video tools</th><td>${Object.entries(jobs.tool_status()).map(([k, ok]) => `<span class="badge ${ok ? "ok" : "warn"}">${k == "sandbox" ? "bwrap" : k.replace("_", "-")}</span>`).join(" ")}
            <span class="muted">· ${config.max_jobs} job(s) at a time${config.yt_dlp_dir ? ` · yt-dlp in ${h(config.yt_dlp_dir)}` : ""}</span></td></tr>
          <tr><th>Node.js</th><td class="mono">${h(process.version)} · ${h(os.hostname())} · up ${Math.floor(process.uptime() / 3600)} h</td></tr>
        </tbody></table></div>
        ${job_rows ? `<h3 style="margin:20px 0 8px">Recent jobs (save from URL, video conversion)</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>#</th><th>User</th><th>Kind</th><th>Source</th><th>State</th><th>Started</th><th>Took</th></tr></thead>
          <tbody>${job_rows}</tbody>
        </table></div>` : ""}
        <div class="form-actions">
          ${simple ? "" : `<form class="inline-form" method="POST" action="/admin/test-mail">
            <label class="field"><span>Test mail to</span><input type="email" name="to" value="${h(me.email || "")}" required></label>
            <button class="btn">Send test mail</button>
          </form>`}
          <a class="btn" href="/admin/backup">Download database backup</a>
        </div>
      </section>
    </main>

    <dialog id="dlg-password">
      <form method="POST">
        <h3>Password of <span class="dlg-name"></span></h3>
        <label class="field"><span>New password</span><input type="password" name="password" minlength="${accounts.MIN_PASSWORD}" autocomplete="new-password"><small>Empty: remove the password. To let the user choose one, use "Reset mail" instead.</small></label>
        <div class="form-actions"><button type="button" class="btn" onclick="this.closest('dialog').close()">Cancel</button><button class="btn btn-primary">Save</button></div>
      </form>
    </dialog>
    <dialog id="dlg-rename">
      <form method="POST">
        <h3>Rename <span class="dlg-name"></span></h3>
        <label class="field"><span>New name</span><input type="text" name="name" maxlength="64" required><small>Their tag, files and birthday move to the new name.</small></label>
        <div class="form-actions"><button type="button" class="btn" onclick="this.closest('dialog').close()">Cancel</button><button class="btn btn-primary">Rename</button></div>
      </form>
    </dialog>
    <dialog id="dlg-email">
      <form method="POST">
        <h3>Email of <span class="dlg-name"></span></h3>
        <label class="field"><span>Email</span><input type="email" name="email" maxlength="254" required></label>
        <div class="form-actions"><button type="button" class="btn" onclick="this.closest('dialog').close()">Cancel</button><button class="btn btn-primary">Save</button></div>
      </form>
    </dialog>
    <script>
      function open_dialog(kind, id, name, value) {
        let dlg = document.getElementById("dlg-" + kind);
        dlg.querySelector(".dlg-name").textContent = name;
        let form = dlg.querySelector("form");
        form.action = "/admin/users/" + id + "/" + kind;
        form.reset();
        if (kind == "rename") form.elements.name.value = name;
        if (kind == "email") form.elements.email.value = value || "";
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
async function approve_application(req, res) {
  let { app, user } = accounts.approve_application(req.params.id, req.auth.user_id);
  let note = "";
  try {
    await mail.application_approved(req, app);
  } catch (e) {
    mail_error(e);
    note = " (the mail to the applicant could not be sent)";
  }
  back(res, `${unsafe_str(user.name)} approved${note}.`, !!note, "applications");
}
async function reject_application(req, res) {
  let app = accounts.reject_application(req.params.id, req.auth.user_id);
  let note = "";
  try {
    await mail.application_rejected(req, app);
  } catch (e) {
    mail_error(e);
    note = " (the mail to the applicant could not be sent)";
  }
  back(res, `The application of ${unsafe_str(app.name)} was rejected${note}.`, !!note, "applications");
}
async function send_link(req, user, purpose) {
  let { token, hours } = accounts.create_token(user, purpose);
  let url = `${mail.base_url(req)}/reset?token=${token}`;
  await (purpose == "invite" ? mail.account_invite : mail.password_reset)(req, user, url, hours);
}
async function create_user(req, res) {
  if (req.auth.mode == "simple") {
    let user = accounts.create_user({ name: req.body.name, email: req.body.email, password: "", is_admin: false, email_optional: true });
    return back(res, `User ${unsafe_str(user.name)} added.`, false, "users");
  }
  let user = accounts.create_user({
    name: req.body.name, email: req.body.email, password: req.body.password, is_admin: req.body.is_admin == "1",
  });
  if (user.password_hash) {
    return back(res, `User ${unsafe_str(user.name)} added.`, false, "users");
  }
  try {
    await send_link(req, user, "invite");
    back(res, `User ${unsafe_str(user.name)} added; a link to set the password was sent to ${user.email}.`, false, "users");
  } catch (e) {
    mail_error(e);
    back(res, `User ${unsafe_str(user.name)} added, but the mail could not be sent: ${e.message}`, true, "users");
  }
}
function user_or_fail(req) {
  let u = auth.user_by_id(req.params.id);
  if (!u) {
    let e = new Error("The user is not found.");
    e.status = 404;
    throw e;
  }
  return u;
}
// The startup administrator is replaced at the next start: no e-mail, password, name or
// rights to change.
function editable_user_or_fail(req) {
  let u = user_or_fail(req);
  if (u.startup_admin) {
    let e = new Error("The startup administrator cannot be changed (it is replaced at the next server start).");
    e.status = 400;
    throw e;
  }
  return u;
}
function set_password(req, res) {
  let u = editable_user_or_fail(req);
  let pw = String(req.body.password || "");
  if (!pw && u.id == req.auth.user_id) {
    return back(res, "You cannot remove your own password.", true);
  }
  if (!pw && u.is_admin) {
    return back(res, "Administrators need a password.", true);
  }
  if (pw) accounts.check_password(pw);
  accounts.set_password(u, pw, req.auth.token_hash);
  if (setting("auth_mode") == "password") {
    db.prepare("DELETE FROM UserTokens WHERE user_id = ? AND token_hash != ?").run(u.id, req.auth.token_hash);
  }
  back(res, pw ? `Password of ${unsafe_str(u.name)} set.` : `Password of ${unsafe_str(u.name)} removed.`, false, "users");
}
async function reset_mail(req, res) {
  let u = editable_user_or_fail(req);
  if (!mail.configured()) {
    return back(res, "Mail is not configured (SMTP_HOST).", true, "users");
  }
  if (!u.email) {
    return back(res, `${unsafe_str(u.name)} has no e-mail address.`, true, "users");
  }
  try {
    await send_link(req, u, u.password_hash ? "reset" : "invite");
    back(res, `A password link was sent to ${u.email}.`, false, "users");
  } catch (e) {
    mail_error(e);
    back(res, `The mail could not be sent: ${e.message}`, true, "users");
  }
}
function set_email(req, res) {
  let u = editable_user_or_fail(req);
  let email = accounts.set_email(u.id, req.body.email);
  back(res, `Email of ${unsafe_str(u.name)}: ${email}`, false, "users");
}
function set_admin(req, res) {
  let u = editable_user_or_fail(req);
  if (u.id == req.auth.user_id) return back(res, "You cannot change your own admin rights.", true);
  let value = req.body.value == "1" ? 1 : 0;
  if (value && !u.password_hash) {
    return back(res, `${unsafe_str(u.name)} needs a password first (set one or send a reset mail): administrators sign in with a password.`, true);
  }
  db.prepare("UPDATE Users SET is_admin = ? WHERE id = ?").run(value, u.id);
  back(res, `${unsafe_str(u.name)} is ${value ? "now an administrator" : "no longer an administrator"}.`, false, "users");
}
function sign_out_user(req, res) {
  let u = user_or_fail(req);
  db.prepare("DELETE FROM UserTokens WHERE user_id = ? AND token_hash != ?").run(u.id, req.auth.token_hash);
  db.prepare("DELETE FROM IP WHERE user_id = ?").run(u.id);
  back(res, `Every browser of ${unsafe_str(u.name)} was signed out.`, false, "users");
}
function delete_user(req, res) {
  let u = user_or_fail(req);
  if (u.id == req.auth.user_id) return back(res, "You cannot delete yourself.", true);
  db.transaction(() => {
    db.prepare("DELETE FROM UserTokens WHERE user_id = ?").run(u.id);
    db.prepare("DELETE FROM PasswordTokens WHERE user_id = ?").run(u.id);
    db.prepare("DELETE FROM IP WHERE user_id = ?").run(u.id);
    db.prepare("DELETE FROM Birthday WHERE user_name = ?").run(u.name);
    db.prepare("DELETE FROM Users WHERE id = ?").run(u.id);
  })();
  back(res, `User ${unsafe_str(u.name)} deleted. Their files are still under the tag ${unsafe_str(u.name)}.`, false, "users");
}
// Rename a user: their tag (files/<name>/ and the records) and birthday move along.
function rename_user(req, res) {
  let u = editable_user_or_fail(req);
  let name = accounts.check_new_name(req.body.name);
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
  back(res, `${unsafe_str(u.name)} is now ${unsafe_str(name)}.`, false, "users");
}
function delete_token(req, res) {
  db.prepare("DELETE FROM UserTokens WHERE id = ? AND token_hash != ?").run(parseInt(req.params.id, 10) || 0, req.auth.token_hash);
  back(res, "The browser was forgotten.", false, "browsers");
}
function delete_ip(req, res) {
  db.prepare("DELETE FROM IP WHERE id = ?").run(parseInt(req.params.id, 10) || 0);
  back(res, "The address was forgotten.", false, "browsers");
}
async function test_mail(req, res) {
  let to = accounts.normalize_email(req.body.to);
  if (!accounts.valid_email(to)) {
    return back(res, "Enter a valid address.", true, "system");
  }
  try {
    await mail.test_mail(req, to);
    back(res, mail.configured() ? `A test mail was sent to ${to}.` : "Mail is not configured: the test mail was written to the log.", !mail.configured(), "system");
  } catch (e) {
    mail_error(e);
    back(res, `The test mail could not be sent: ${e.message}`, true, "system");
  }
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
  layout, login_page, login_post, logout_post, signup_page, signup_post, forgot_page, forgot_post,
  reset_page, reset_post, require_admin, guarded, admin_page, save_settings, approve_application,
  reject_application, create_user, set_password, reset_mail, set_email, set_admin, sign_out_user,
  delete_user, rename_user, delete_token, delete_ip, test_mail, backup,
};
