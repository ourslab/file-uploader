// File uploader server (Node.js + Express + SQLite). Start with pm2:
//   pm2 start ecosystem.config.js
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const config = require("./config");
const { db, setting, setting_int } = require("./db");
const auth = require("./auth");
const pages = require("./pages");
const uploader = require("./uploader");
const editor = require("./editor");
const slack = require("./slack");
const jobs = require("./jobs");
const messages = require("./messages");

const ROOT = config.root;
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", !!config.trust_proxy);
app.set("query parser", "simple");

// ---- headers for everything ----
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "same-origin");
  res.set("X-Frame-Options", "SAMEORIGIN");
  next();
});

// ---- static assets of the pages (no login needed: nothing secret) ----
const static_opts = { index: false, dotfiles: "ignore", maxAge: "1h" };
function send_root_file(name) {
  return (req, res) => res.sendFile(path.join(ROOT, name), { maxAge: "1d" });
}
app.get("/favicon.ico", send_root_file("favicon.ico"));
app.get("/public-background.webp", send_root_file("public-background.webp"));
app.use("/admin/admin.css", (req, res) => res.sendFile(path.join(ROOT, "admin", "admin.css")));

// ---- who is this, and site-wide rules ----
function same_origin(req) {
  let origin = req.get("origin");
  if (!origin || origin == "null") {
    return !origin;
  }
  let host;
  try {
    host = new URL(origin).host;
  } catch (e) {
    return false;
  }
  let hosts = [req.get("host")];
  if (config.trust_proxy && req.get("x-forwarded-host")) {
    hosts.push(String(req.get("x-forwarded-host")).split(",")[0].trim());
  }
  return hosts.includes(host);
}
const PUBLIC_PATHS = ["/login", "/signup", "/logout", "/forgot", "/reset"];
function site(req, res, next) {
  // Forms of other sites must not act for the user (the cookie is also SameSite=Lax).
  if (req.method == "POST" && !same_origin(req)) {
    return res.status(403).type("text").send("Cross-site request refused.");
  }
  let host = String(req.hostname || "");
  let proto = auth.is_secure(req) ? "https" : "http";
  if (setting_int("https_only") && proto != "https") {
    proto = "https";
    if (req.method == "GET") {
      return res.redirect(301, `https://${req.get("host")}${req.originalUrl}`);
    }
  }
  if (setting_int("domain_only") && setting("domain_name") && host != setting("domain_name") && req.method == "GET") {
    return res.redirect(301, `${proto}://${setting("domain_name")}${req.originalUrl}`);
  } else if (!setting_int("domain_only") && setting_int("ip_only") && setting("ip_address") && host != setting("ip_address") && req.method == "GET") {
    return res.redirect(301, `${proto}://${setting("ip_address")}${req.originalUrl}`);
  }
  auth.identify(req, res);
  let url_path = req.originalUrl.split("?")[0];
  let open = PUBLIC_PATHS.includes(url_path) || url_path.startsWith("/admin");
  // Maintenance: administrators only.
  if (setting_int("debug") && !req.auth.admin && !open) {
    return res.status(503).sendFile(path.join(ROOT, "maintenance.html"));
  }
  // Without mail: applications and password resets (by mail) are off.
  if (req.auth.mode == "simple" && ["/signup", "/forgot", "/reset"].includes(url_path)) {
    return res.redirect(302, "/file-uploader/");
  }
  // With mail, nothing (file lists, files, tags, birthdays, editor, Slack archive) without
  // a user: signed in with a password, or (in the "ip" mode) a browser already known as a
  // user. In the "simple" mode a browser without a user is "public".
  if (!req.auth.user && !open && req.auth.mode != "simple") {
    if (req.method == "GET" && !("ajax" in req.query) && !/[?&]api=/.test(req.originalUrl)) {
      return res.redirect(302, "/login?next=" + encodeURIComponent(req.originalUrl));
    }
    return res.status(401).type("text").send("Please sign in again (the session has ended). Reload the page.");
  }
  // The startup administrator (random name, replaced at each start) is for the admin
  // page only: nothing (files, tags, birthdays) is left under its name.
  if (req.auth.user && req.auth.user.startup_admin && !open) {
    if (req.method == "GET") {
      return res.redirect(302, "/admin/");
    }
    return res.status(403).type("text").send("The startup administrator can only use the admin page.");
  }
  next();
}

// ---- uploaded files (behind the login in the password mode) ----
// Uploaded HTML/SVG may run scripts, forms, pop-ups and dialogs, but in a sandbox without
// allow-same-origin: the page gets an origin of its own ("null"), so it cannot act as the
// user on this site (no cookies; same_origin refuses its POSTs, and CORS hides answers).
const UPLOAD_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
function file_headers(res, file) {
  if (/\.(html?|xhtml|svg|xml|mht|mhtml)$/i.test(file)) {
    res.set("Content-Security-Policy", UPLOAD_SANDBOX);
  }
  res.set("Cache-Control", "no-cache");
}
app.use("/file-uploader/files", site, express.static(path.join(config.storage_dir, "files"), { index: false, dotfiles: "ignore", fallthrough: false, setHeaders: file_headers }));
app.use("/slack-archiver/files", site, express.static(path.join(config.slack_dir, "files"), { index: false, dotfiles: "ignore", fallthrough: false, setHeaders: file_headers }));

// Page assets. Only these kinds of files, so that nothing else in the folders is served.
const ASSET = /\.(css|m?js|png|gif|jpe?g|webp|svg|ico|woff2?|ttf|map|json|bcmap|pfb|wasm|ftl|properties|html)$/i;
for (let dir of ["file-uploader", "latex-editor", "slack-archiver"]) {
  let serve = express.static(path.join(ROOT, dir), static_opts);
  app.use(`/${dir}`, (req, res, next) => (ASSET.test(req.path) && !req.path.startsWith("/files/") ? serve(req, res, next) : next()));
}

// ---- pages ----
const body_form = express.urlencoded({ extended: false, limit: "64mb", parameterLimit: 100000 });
const tmp_dir = path.join(config.storage_dir, ".upload-tmp");
fs.mkdirSync(tmp_dir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: tmp_dir,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString("hex")),
  }),
  defParamCharset: "utf8",
  limits: {
    fileSize: config.max_upload_bytes,
    files: config.max_upload_files,
    fieldSize: 64 * 1024 * 1024,
    fields: 100000,
    parts: 200000,
  },
}).any();
function body(req, res, next) {
  if (req.method != "POST") {
    req.body = {};
    return next();
  }
  if (req.is("multipart/form-data")) {
    return upload(req, res, next);
  }
  body_form(req, res, err => {
    req.body = req.body || {};
    next(err);
  });
}

app.get("/", (req, res) => res.redirect(301, "/file-uploader/"));
for (let old of ["/index.php", "/file-uploader/index.php", "/latex-editor/index.php", "/slack-archiver/index.php"]) {
  app.all(old, (req, res) => {
    let qs = req.originalUrl.split("?")[1];
    res.redirect(301, old.replace(/index\.php$/, "") + (qs ? "?" + qs : ""));
  });
}
app.get("/login", site, (req, res) => (req.auth.user && req.auth.authenticated ? res.redirect(302, req.query.next && /^\/(?![\/\\])/.test(req.query.next) ? req.query.next : "/file-uploader/") : pages.login_page(req, res)));
app.post("/login", site, body, pages.login_post);
app.get("/signup", site, (req, res) => pages.signup_page(req, res));
app.post("/signup", site, body, pages.signup_post);
app.get("/forgot", site, (req, res) => pages.forgot_page(req, res));
app.post("/forgot", site, body, (req, res, next) => pages.forgot_post(req, res).catch(next));
app.get("/reset", site, (req, res) => pages.reset_page(req, res));
app.post("/reset", site, body, pages.reset_post);
app.post("/logout", site, body, pages.logout_post);

// Long jobs (saving from a URL, video conversion) and their progress, as JSON.
app.post("/file-uploader/rename", site, body, uploader.rename);
app.get("/file-uploader/messages", site, messages.list);
app.post("/file-uploader/messages", site, body, messages.add);
app.post("/file-uploader/messages/:id/delete", site, body, messages.remove);
app.get("/file-uploader/jobs", site, jobs.list);
app.post("/file-uploader/jobs", site, body, jobs.create);
app.post("/file-uploader/jobs/:id/cancel", site, body, jobs.cancel);
app.post("/file-uploader/jobs/:id/dismiss", site, body, jobs.dismiss);
app.all("/file-uploader/", site, body, (req, res, next) => uploader.handle(req, res).catch(next));
app.all("/latex-editor/", site, body, (req, res, next) => editor.handle(req, res).catch(next));
app.get(["/latex-editor/pdf-viewer", "/latex-editor/pdf-viewer.php"], site, editor.pdf_viewer);
app.get(["/latex-editor/pdf-viewer2", "/latex-editor/pdf-viewer2.php"], site, editor.pdf_viewer2);
app.get("/slack-archiver/", site, slack.handle);

const admin = express.Router();
admin.use(site, pages.require_admin, body);
admin.get("/", pages.admin_page);
const g = pages.guarded;
admin.post("/settings", g(pages.save_settings));
admin.post("/applications/:id/approve", g(pages.approve_application));
admin.post("/applications/:id/reject", g(pages.reject_application));
admin.post("/users", g(pages.create_user));
admin.post("/users/:id/password", g(pages.set_password));
admin.post("/users/:id/reset-mail", g(pages.reset_mail));
admin.post("/users/:id/email", g(pages.set_email));
admin.post("/users/:id/rename", g(pages.rename_user));
admin.post("/users/:id/admin", g(pages.set_admin));
admin.post("/users/:id/signout", g(pages.sign_out_user));
admin.post("/users/:id/delete", g(pages.delete_user));
admin.post("/tokens/:id/delete", g(pages.delete_token));
admin.post("/ips/:id/delete", g(pages.delete_ip));
admin.post("/test-mail", g(pages.test_mail));
admin.get("/backup", pages.backup);
app.use("/admin", admin);

app.use((req, res) => res.status(404).type("text").send("Not found"));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  for (let f of req.files || []) {
    fs.rm(f.path, { force: true }, () => {});
  }
  if (err instanceof multer.MulterError) {
    let limits = {
      LIMIT_FILE_SIZE: `A file is larger than the limit (${Math.round(config.max_upload_bytes / 1024 / 1024)} MB).`,
      LIMIT_FILE_COUNT: `Too many files in one request (limit ${config.max_upload_files}).`,
    };
    return res.status(413).type("text").send(limits[err.code] || err.message);
  }
  if (err.status && err.status < 500) {
    return res.status(err.status).type("text").send(err.message);
  }
  console.error(new Date().toISOString(), req.method, req.originalUrl, err);
  res.status(500).type("text").send(`Internal server error: ${err.message}`);
});

// ---- at every start: an administrator with a random name and password ----
function startup_admin() {
  let { name, password } = require("./accounts").create_startup_admin();
  console.log("============================================================");
  console.log(" Administrator for this run of the server (replaced at the next start):");
  console.log(`   user name: ${name}`);
  console.log(`   password:  ${password}`);
  console.log(" Sign in at /login to use the admin page (/admin/).");
  console.log("============================================================");
}

if (require.main === module) {
  startup_admin();
  jobs.recover();
  const accounts = require("./accounts");
  accounts.purge_tokens();
  setInterval(() => accounts.purge_tokens(), 24 * 3600 * 1000).unref();
  let server;
  if (config.tls && config.tls.cert && config.tls.key) {
    server = https.createServer({
      cert: fs.readFileSync(path.resolve(ROOT, config.tls.cert)),
      key: fs.readFileSync(path.resolve(ROOT, config.tls.key)),
    }, app);
    if (config.http_redirect_port) {
      http.createServer((req, res) => {
        let host = String(req.headers.host || "").replace(/:\d+$/, "");
        let port = config.port == 443 ? "" : `:${config.port}`;
        res.writeHead(301, { Location: `https://${host}${port}${req.url}` });
        res.end();
      }).listen(config.http_redirect_port, config.host);
    }
  } else {
    server = http.createServer(app);
  }
  // Compiles and big uploads take long.
  server.requestTimeout = 0;
  server.headersTimeout = 120 * 1000;
  server.listen(config.port, config.host, () => {
    console.log(`file-uploader listening on ${config.tls ? "https" : "http"}://${config.host}:${config.port} (db ${config.db_path}, storage ${config.storage_dir})`);
  });
  let stop = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

module.exports = app;
