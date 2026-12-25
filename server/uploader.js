// The file uploader page (/file-uploader/): port of file-uploader/*.php. The HTML and
// the POST parameters are the same as before, so file-uploader.js works unchanged.
"use strict";
const fs = require("fs");
const path = require("path");
const config = require("./config");
const { db, setting, setting_int } = require("./db");
const auth = require("./auth");
const accounts = require("./accounts");
const U = require("./util");
const C = require("./conversions");
const M = require("./messages");
const { h, safe_str, unsafe_str, plural_files, parse_ids, ext_of, stem_of, dirname_of } = U;

// ---- request context (the globals of the PHP version) ----
function make_context(req, res) {
  let qs = req.originalUrl.split("?")[1] || "";
  let query = Object.fromEntries(new URLSearchParams(qs));
  let c = {
    req, res, query,
    body: req.body || {},
    path: req.path,
    auth: req.auth,
    msg: [], warn: [], notice: [], error_popups: [],
    js_init: "", js_onload: "",
    conv_errors: [], conv_note: null,
    img_exts: setting("image_extensions").split(":").filter(Boolean),
    files_per_page: setting_int("files_per_page"),
    reload_time: setting_int("reload_time"),
    public_mode: setting_int("public_mode") != 0,
    trash_retention_days: Math.max(1, setting_int("trash_retention_days") || 7),
    image_size_limit_mb: Math.max(0.1, parseFloat(setting("image_size_limit_mb")) || 10),
    convert_enabled: true,
    upload_code: null,
  };
  Object.defineProperty(c, "user_name", { get: () => c.auth.user_name });
  Object.defineProperty(c, "user_id", { get: () => c.auth.user_id });
  Object.defineProperty(c, "admin", { get: () => c.auth.admin });
  if ("reload" in query) {
    c.reload_time = parseInt(query.reload, 10) || 0;
  }
  return c;
}
function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}
function nonempty(v) {
  return v !== undefined && v !== null && v !== "" && v !== "0";
}
// URL of this page with the current query (without "ajax"), changed by add / del.
function temp_url(c, add = null, value = null, del = null) {
  let qobj = Object.assign({}, c.query);
  if (add) qobj[add] = value ?? "";
  if (del) delete qobj[del];
  let s = c.path + "?";
  for (let [k, v] of Object.entries(qobj)) {
    if (k == "ajax") continue;
    s += `${encodeURIComponent(k)}=${encodeURIComponent(v)}&`;
  }
  return s;
}
function full_url(c) {
  return temp_url(c);
}

// Background image: one of the user's, else one of everybody's.
function pick_background(a, all = false) {
  if (setting_int("public_mode") != 0 || a.user_name == "public") {
    return setting("default_background_public");
  }
  let mine = db.prepare("SELECT url FROM Backgrounds WHERE user_id = ?").all(a.user_id);
  let list = mine.length == 0 || all ? db.prepare("SELECT url FROM Backgrounds").all() : mine;
  if (list.length == 0) {
    return "";
  }
  return list[Math.floor(Math.random() * list.length)].url;
}

// ---- users (users.php) ----
function process_user_name(c) {
  if (!has(c.body, "user-name")) {
    return;
  }
  let a = c.auth;
  let new_name = safe_str(unsafe_str(c.body["user-name"]).trim());
  if (a.mode == "password") {
    // Signed in: the name belongs to the account (renamed on the admin page).
    if (new_name !== a.user_name) {
      c.warn.push("The user name cannot be changed here. Ask an administrator.");
      for (let k of ["name", "year", "month", "day", "favorite"]) delete c.body[`birthday-${k}`];
    }
    return;
  }
  if (new_name === "" || new_name == "Unknown" || new_name == "public" || /[\/]|&#092;/.test(new_name) || new_name == "." || new_name == "..") {
    c.warn.push("Please enter a user name.");
    return;
  }
  let existing = auth.user_by_name(new_name);
  let keep_birthday = () => {
    for (let k of ["name", "year", "month", "day", "favorite"]) delete c.body[`birthday-${k}`];
  };
  if (a.mode == "simple") {
    // Without mail (as the PHP version): a new name makes the user; an existing name is
    // taken over by this browser without a password. The startup administrator's name
    // is only for its /login.
    if (existing && existing.startup_admin) {
      c.warn.push(`The name ${new_name} cannot be used.`);
      keep_birthday();
      return;
    }
    if (!existing) {
      let r = db.prepare("INSERT INTO Users (name, created_at) VALUES (?, datetime('now', 'localtime'))").run(new_name);
      existing = auth.user_by_id(r.lastInsertRowid);
    } else if (existing.id != a.user_id) {
      keep_birthday();
    }
    let changed = existing.id != a.user_id || a.user_unset;
    auth.token_bind(a.token_hash, existing.id, a.ip, 0);
    if (changed) {
      db.prepare("UPDATE Users SET last_login = datetime('now', 'localtime') WHERE id = ?").run(existing.id);
    }
    Object.assign(a, { user: existing, user_id: existing.id, user_name: existing.name, user_unset: false, authenticated: false, admin: false });
    if (changed) {
      c.msg.push(`This browser now uses the name ${a.user_name}.`);
    }
    return;
  }
  if (!existing) {
    // Accounts are made by administrators or by an approved application (/signup).
    c.warn.push(`There is no user named ${new_name}. Choose an existing user, or apply for an account: <a href="/signup">/signup</a>`);
    keep_birthday();
    return;
  }
  let switching = existing.id != a.user_id;
  if (switching) {
    // Taking over an existing user's name (and their files): only for someone who can
    // sign in as them, so their password is checked here. Their birthday and favorite
    // stay as they are, whatever the form sent along.
    keep_birthday();
    if (!existing.password_hash) {
      c.warn.push(`${new_name} has no password, so this browser cannot be checked as ${new_name}. Ask an administrator to send ${new_name} a password mail.`);
      return;
    }
    if (auth.login_blocked(a.ip)) {
      c.warn.push("Too many wrong passwords. Try again later.");
      return;
    }
    if (!auth.verify_password(String(c.body["user-password"] ?? ""), existing.password_hash)) {
      auth.login_failed(a.ip);
      c.warn.push(`The password of ${new_name} is wrong. The name was not changed.`);
      return;
    }
    auth.login_succeeded(a.ip);
  }
  let user = existing;
  if (user) {
    let changed = switching || a.user_unset;
    // Switching: signed in as that user (their password was given). The same user:
    // as before.
    let keep_auth = switching || a.authenticated;
    auth.token_bind(a.token_hash, user.id, a.ip, keep_auth ? 1 : 0);
    if (switching) {
      db.prepare("UPDATE Users SET last_login = datetime('now', 'localtime') WHERE id = ?").run(user.id);
    }
    auth.ip_remember(a.ip, user.id);
    a.user = user;
    a.user_id = user.id;
    a.user_name = user.name;
    a.user_unset = false;
    a.authenticated = keep_auth;
    a.admin = keep_auth && !!user.is_admin;
    if (changed) {
      c.msg.push(`This browser now uses the name ${a.user_name}.`);
    }
  }
}
// The e-mail address of a signed-in user (profile dialog). Only after a password
// sign-in: the address is where password reset links go.
function process_user_email(c) {
  if (!has(c.body, "user-email") || !c.auth.user || c.auth.mode == "simple") {
    return;
  }
  if (!c.auth.authenticated) {
    c.warn.push("Sign in with your password to change the e-mail address.");
    return;
  }
  let email = accounts.normalize_email(c.body["user-email"]);
  if (email === (c.auth.user.email || "")) {
    return;
  }
  try {
    accounts.set_email(c.auth.user.id, email);
    c.auth.user.email = email;
    c.msg.push(`Your e-mail address is now ${email}.`);
  } catch (e) {
    if (!e.status) throw e;
    c.warn.push(e.message);
  }
}
function load_birthday(c) {
  if (c.user_name == "public") {
    c.birth = { y: 2000, m: 1, d: 1, favorite: "" };
    return;
  }
  let row = db.prepare("SELECT * FROM Birthday WHERE user_name = ?").get(c.user_name);
  if (row) {
    c.birth = { y: parseInt(row.year, 10) || 0, m: parseInt(row.month, 10) || 0, d: parseInt(row.day, 10) || 0, favorite: safe_str(row.favorite) };
  } else {
    db.prepare("INSERT INTO Birthday (user_name, year, month, day, favorite) VALUES (?, 0, 0, 0, '')").run(c.user_name);
    c.birth = { y: 0, m: 0, d: 0, favorite: "" };
  }
}

// ---- permissions and files (show-files-list.php) ----
function is_removable_file(c, tag) {
  if (!auth.user_by_name(tag)) return true;
  if (tag == c.user_name) return true;
  if (tag == "public") return true;
  if (c.admin) return true;
  return false;
}
function abs(rel) {
  return C.abs_storage(rel);
}
// Delete a record, and its file only when no other record still points at it.
function remove_file_record(data) {
  db.prepare("DELETE FROM SentFiles WHERE id = ?").run(data.id);
  let others = db.prepare("SELECT id FROM SentFiles WHERE path = ?").get(data.path);
  if (!others) {
    if (C.is_file(abs(data.path))) {
      fs.unlinkSync(abs(data.path));
    }
    prune_upload_dir(data.path);
  }
}
// Files the LaTeX editor keeps in an upload directory. They do not keep an otherwise
// empty upload alive.
function is_internal_upload_file(name) {
  return /^\.editor-(write\.lock|compile\.lock|revs\.json|settings\.json)$/.test(name);
}
// Remove empty folders below dir (bottom up); returns whether dir is empty now.
// Symbolic links are left alone and not followed.
function remove_empty_dirs(dir) {
  let empty = true;
  for (let entry of fs.readdirSync(dir)) {
    let p = path.join(dir, entry);
    let st = fs.lstatSync(p);
    if (st.isDirectory() && remove_empty_dirs(p)) {
      try {
        fs.rmdirSync(p);
        continue;
      } catch (e) {}
    }
    empty = false;
  }
  return empty;
}
// After a file of an upload (files/<tag>/<code>/...) is deleted or moved away: remove
// the folders it left empty, and the upload directory itself once nothing but the
// editor's internal files is left in it.
function prune_upload_dir(file_path) {
  let parts = file_path.split("/");
  if (parts.length < 4 || parts[0] !== "files" || parts.includes("..") || parts.includes("")) {
    return;
  }
  let root = abs(parts.slice(0, 3).join("/"));
  try {
    if (!fs.lstatSync(root).isDirectory()) return;
  } catch (e) {
    return;
  }
  remove_empty_dirs(root);
  let left = fs.readdirSync(root);
  for (let entry of left) {
    if (!is_internal_upload_file(entry) || !C.is_file(path.join(root, entry))) {
      return;
    }
  }
  for (let entry of left) {
    fs.unlinkSync(path.join(root, entry));
  }
  try {
    fs.rmdirSync(root);
  } catch (e) {}
}

// New upload code: date("YmdHis"), one second later when taken.
const reserved_codes = new Set();
async function new_code() {
  for (;;) {
    let code = U.now_code();
    if (!reserved_codes.has(code) && !db.prepare("SELECT id FROM SentFiles WHERE code = ?").get(code)) {
      reserved_codes.add(code);
      setTimeout(() => reserved_codes.delete(code), 10000);
      return code;
    }
    await U.sleep(1000);
  }
}

// POST files-pack (comma separated ids): zip the selected files, whatever upload
// they belong to, into packed_<date>.zip as a new upload of the current tag.
async function process_files_pack(c, file_tag) {
  if (!nonempty(c.body["files-pack"])) {
    return;
  }
  let members = [];
  for (let id of parse_ids(c.body["files-pack"])) {
    let data = db.prepare("SELECT * FROM SentFiles WHERE id = ?").get(id);
    if (data && C.is_file(abs(data.path))) {
      members.push(data);
    }
  }
  if (members.length == 0) {
    c.warn.push("None of the selected files exist on the server.");
    return;
  }
  let code = await new_code();
  let dst_dir = `files/${file_tag}/${code}`;
  let zip_name = `packed_${code}.zip`;
  fs.mkdirSync(abs(dst_dir), { recursive: true });
  // Link the files into a staging directory under unique names, so files with the
  // same name from different uploads do not collide inside the ZIP. Files from folder
  // uploads keep their folders inside the ZIP.
  let stage = path.join(abs(dst_dir), "_pack");
  fs.mkdirSync(stage);
  let used = new Set();
  for (let data of members) {
    let name = data.name;
    let dir = dirname_of(name) == "." ? "" : dirname_of(name) + "/";
    let stem = stem_of(name);
    let ext = ext_of(name) === "" ? "" : name.split(".").pop();
    for (let i = 2; used.has(name); i++) {
      name = ext === "" ? `${dir}${stem} (${i})` : `${dir}${stem} (${i}).${ext}`;
    }
    used.add(name);
    if (dir !== "") {
      fs.mkdirSync(path.join(stage, dir), { recursive: true });
    }
    fs.symlinkSync(fs.realpathSync(abs(data.path)), path.join(stage, name));
  }
  c.conv_errors = [];
  let ok = await C.sh(c, `zip -q ${U.q("../" + zip_name)} ${Array.from(used).map(U.q).join(" ")}`, stage);
  fs.rmSync(stage, { recursive: true, force: true });
  if (ok) {
    C.register_output(abs(dst_dir), dst_dir, zip_name, code, file_tag);
    c.msg.push(`Packed ${plural_files(members.length)} into ${zip_name}.`);
  } else {
    try {
      fs.rmdirSync(abs(dst_dir));
    } catch (e) {}
    c.warn.push("Pack failed.");
    c.error_popups.push([`Pack failed: ${zip_name}`, c.conv_errors.join("\n\n")]);
  }
}

function move_into_place(tmp, dest) {
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    if (e.code !== "EXDEV") throw e;
    fs.copyFileSync(tmp, dest);
    fs.unlinkSync(tmp);
  }
}
async function process_files_sent(c, file_tag, code) {
  let files = (c.req.files || []).filter(f => f.fieldname == "files[]" || f.fieldname == "files");
  if (code !== null) {
    let data = db.prepare("SELECT tag FROM SentFiles WHERE code = ?").get(code);
    if (data && !is_removable_file(c, data.tag)) {
      if (files.length) {
        c.warn.push("You cannot upload into this upload code: it belongs to another user.");
      }
      return;
    }
  }
  if (files.length == 0) {
    return;
  }
  if (code === null) {
    code = await new_code();
  }
  // Files added to an existing upload go where its files are.
  let dst_dir = `files/${file_tag}/${code}`;
  let first = db.prepare("SELECT id, name, path FROM SentFiles WHERE code = ? AND tag = ? ORDER BY id LIMIT 1").get(code, file_tag);
  if (first) {
    dst_dir = C.upload_root_of(first);
  }
  fs.mkdirSync(abs(dst_dir), { recursive: true });
  let files_count = 0;
  let upload_errors = [];
  // paths[] (same order as files[]) carries the path inside a dropped or chosen
  // folder, e.g. "report/fig/a.png"; the folders are recreated under the upload.
  let paths = c.body.paths;
  if (!Array.isArray(paths)) {
    paths = paths === undefined ? (Array.isArray(c.body["paths[]"]) ? c.body["paths[]"] : (c.body["paths[]"] !== undefined ? [c.body["paths[]"]] : [])) : [paths];
  }
  for (let [a, f] of files.entries()) {
    let file_name = safe_str(f.originalname);
    if (paths[a] !== undefined) {
      let rel = U.safe_rel_path(paths[a]);
      if (rel !== "") {
        file_name = rel;
      }
    }
    if (file_name === "" || file_name.split("/").pop() === "") {
      upload_errors.push(`${f.originalname}: invalid file name`);
      continue;
    }
    if (file_name.split(".").pop() == "php") {
      file_name += ".txt";
    }
    let file_path = `${dst_dir}/${file_name}`;
    let dest = abs(file_path);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
    } catch (e) {
      upload_errors.push(`${file_name}: could not create the folder (a file with the same name exists?)`);
      continue;
    }
    if (C.is_dir(dest)) {
      upload_errors.push(`${file_name}: could not be saved on the server`);
      continue;
    }
    try {
      move_into_place(f.path, dest);
    } catch (e) {
      upload_errors.push(`${file_name}: could not be saved on the server`);
      continue;
    }
    files_count += 1;
    let row = db.prepare("SELECT id FROM SentFiles WHERE name = ? AND code = ?").get(file_name, code);
    if (row) {
      db.prepare("UPDATE SentFiles SET stt = 1, hidden_at = NULL, updated_at = ? WHERE id = ?").run(U.time_stamp(), row.id);
    } else {
      db.prepare("INSERT INTO SentFiles (name, path, code, tag, stt, updated_at) VALUES (?, ?, ?, ?, 1, ?)").run(file_name, file_path, code, file_tag, U.time_stamp());
    }
  }
  c.upload_code = code;
  if (upload_errors.length > 0) {
    c.error_popups.push(["Some files could not be uploaded", upload_errors.join("\n")]);
  }
  // A large folder is sent in several requests (upload-final=0 until the last one).
  if (c.body["upload-final"] === "0" && files_count > 0) {
    return;
  }
  if (nonempty(c.body["upload-total"]) && parseInt(c.body["upload-total"], 10) > 1) {
    c.msg.push(`${plural_files(parseInt(c.body["upload-total"], 10))} uploaded.`);
  } else if (files_count == 0) {
    c.warn.push("Some error occurred while submitting your file.");
  } else if (files_count == 1) {
    c.msg.push("Your file has been successfully submitted.");
  } else {
    c.msg.push("Your files have been successfully submitted.");
  }
}
// Hidden files (stt=0) are the trash. hidden_at records when a file entered it,
// and files older than trash_retention_days are removed permanently.
function maintain_trash(c) {
  db.prepare("UPDATE SentFiles SET hidden_at = datetime('now', 'localtime') WHERE stt = 0 AND hidden_at IS NULL").run();
  db.prepare("UPDATE SentFiles SET hidden_at = NULL WHERE stt = 1 AND hidden_at IS NOT NULL").run();
  let days = c.trash_retention_days;
  let old = db.prepare(`SELECT * FROM SentFiles WHERE stt = 0 AND hidden_at < datetime('now', 'localtime', '-${days} days')`).all();
  for (let data of old) {
    remove_file_record(data);
  }
}
// POST files-trash / files-restore / files-purge: comma separated record ids.
function process_files_bulk(c) {
  for (let action of ["files-trash", "files-restore", "files-purge"]) {
    if (!nonempty(c.body[action])) {
      continue;
    }
    let done = 0;
    let denied = 0;
    for (let id of parse_ids(c.body[action])) {
      let data = db.prepare("SELECT * FROM SentFiles WHERE id = ?").get(id);
      if (!data) continue;
      if (!is_removable_file(c, data.tag)) {
        denied++;
        continue;
      }
      let stt = parseInt(data.stt, 10);
      if (action == "files-trash" && stt == 1) {
        db.prepare("UPDATE SentFiles SET stt = 0, hidden_at = datetime('now', 'localtime') WHERE id = ?").run(id);
        done++;
      } else if (action == "files-restore" && stt == 0) {
        db.prepare("UPDATE SentFiles SET stt = 1, hidden_at = NULL WHERE id = ?").run(id);
        done++;
      } else if (action == "files-purge" && stt == 0) {
        remove_file_record(data);
        done++;
      }
    }
    if (done > 0) {
      if (action == "files-trash") {
        c.msg.push(`${plural_files(done)} moved to the trash. They are deleted permanently after ${c.trash_retention_days} days.`);
      } else if (action == "files-restore") {
        c.msg.push(`${plural_files(done)} restored.`);
      } else {
        c.msg.push(`${plural_files(done)} deleted permanently.`);
      }
    }
    if (denied > 0) {
      c.warn.push(`${plural_files(denied)} could not be changed: they belong to another user.`);
    }
  }
}
// POST files-move (comma separated ids) + move-tag: move files to another tag,
// on disk too (files/<tag>/<code>/<name>). Used by dragging rows onto a tag.
function process_files_move(c) {
  if (!nonempty(c.body["files-move"]) || !has(c.body, "move-tag")) {
    return;
  }
  let raw = safe_str(String(c.body["move-tag"]).trim());
  let to = U.safe_tag(c.body["move-tag"]);
  if (to === "" || to !== raw) {
    c.warn.push("The tag name is invalid.");
    return;
  }
  let moved = 0, denied = 0;
  let conflicts = [], failed = [];
  for (let id of parse_ids(c.body["files-move"])) {
    let data = db.prepare("SELECT * FROM SentFiles WHERE id = ?").get(id);
    if (!data || data.tag == to) continue;
    if (!is_removable_file(c, data.tag)) {
      denied++;
      continue;
    }
    let dst = `files/${to}/${data.code}/${data.name}`;
    let exists = db.prepare("SELECT id FROM SentFiles WHERE tag = ? AND code = ? AND name = ?").get(to, data.code, data.name);
    if (exists || fs.existsSync(abs(dst))) {
      conflicts.push(data.name);
      continue;
    }
    fs.mkdirSync(path.dirname(abs(dst)), { recursive: true });
    if (C.is_file(abs(data.path))) {
      try {
        fs.renameSync(abs(data.path), abs(dst));
      } catch (e) {
        failed.push(data.name);
        continue;
      }
    }
    // Older duplicate records may share the path; move them along.
    db.prepare("UPDATE SentFiles SET tag = ?, path = ? WHERE path = ? AND tag = ?").run(to, dst, data.path, data.tag);
    prune_upload_dir(data.path);
    moved++;
  }
  if (moved > 0) c.msg.push(`${plural_files(moved)} moved to ${to}.`);
  if (denied > 0) c.warn.push(`${plural_files(denied)} could not be moved: they belong to another user.`);
  if (conflicts.length > 0) c.warn.push(`Not moved, a file with the same name already exists in ${to}: ${conflicts.join(", ")}`);
  if (failed.length > 0) c.warn.push(`Could not move on the server: ${failed.join(", ")}`);
}
// POST /file-uploader/rename?api=1 id, name (the new name, in the file's folder),
// overwrite=1: renames a file (on disk too). A file of the upload with that name (in
// the trash too) is only replaced with overwrite=1: its records are deleted.
// Answers { ok, file } | 409 { conflict: { name, trashed } } | { error }.
async function rename(req, res) {
  let a = req.auth;
  let c = { user_name: a.user_name, admin: a.admin };
  let fail = (message, status = 400) => Object.assign(new Error(message), { status });
  try {
    let b = req.body || {};
    let data = db.prepare("SELECT * FROM SentFiles WHERE id = ? AND stt = 1").get(parseInt(b.id, 10) || 0);
    if (!data) throw fail("ファイルが見つかりません。", 404);
    if (!is_removable_file(c, data.tag)) throw fail("ほかのユーザのファイルは名前を変えられません。", 403);
    let raw = String(b.name ?? "").trim();
    if (/[\/\\]/.test(raw)) throw fail("名前に / や \\ は使えません。");
    let base = safe_str(raw);
    if (base === "" || base === "." || base === ".." || base.length > 255 || /[\x00-\x1f\x7f]/.test(base)) {
      throw fail("この名前は使えません。");
    }
    if (ext_of(base) == "php") base += ".txt";
    let folder = data.name.includes("/") ? data.name.slice(0, data.name.lastIndexOf("/") + 1) : "";
    let name = folder + base;
    let file = () => ({ id: data.id, name: unsafe_str(name) });
    if (name === data.name) {
      return res.json({ ok: true, file: file() });
    }
    let root = C.upload_root_of(data);
    let dst = `${root}/${name}`;
    let result = await U.with_lock("dir:" + root, () => {
      let now = db.prepare("SELECT * FROM SentFiles WHERE id = ? AND stt = 1").get(data.id);
      if (!now || now.name !== data.name || now.path !== data.path) throw fail("ファイルが変更されました。一覧を読み込み直してください。", 409);
      if (C.is_dir(abs(dst))) throw fail("同じ名前のフォルダがあるので、この名前にはできません。", 409);
      let same = db.prepare("SELECT * FROM SentFiles WHERE tag = ? AND code = ? AND name = ? AND path != ?").all(data.tag, data.code, name, data.path);
      let on_disk = false;
      try {
        fs.lstatSync(abs(dst));
        on_disk = true;
      } catch (e) {}
      if ((same.length > 0 || on_disk) && b.overwrite != "1") {
        return { conflict: { name: unsafe_str(name), trashed: same.length > 0 && same.every(r => r.stt == 0) } };
      }
      // Overwrite: the records with the name go, with their file.
      for (let r of same) {
        remove_file_record(r);
      }
      if (C.is_file(abs(data.path))) {
        fs.renameSync(abs(data.path), abs(dst));
      }
      // Older duplicate records share the path; they are renamed along.
      db.prepare("UPDATE SentFiles SET name = ?, path = ? WHERE path = ? AND tag = ?").run(name, dst, data.path, data.tag);
      return { ok: true, replaced: same.length > 0 || on_disk };
    });
    if (result.conflict) {
      return res.status(409).json(result);
    }
    res.json({ ok: true, replaced: result.replaced, file: file() });
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(new Date().toISOString(), "[rename]", e);
    res.status(e.status && e.status < 500 ? e.status : 500).json({ error: e.status && e.status < 500 ? e.message : "名前を変更できませんでした。" });
  }
}
async function process_files_convert(c) {
  if (!nonempty(c.body.convert) || !nonempty(c.body["convert-file"])) {
    return;
  }
  let conv_id = String(c.body.convert);
  let file_id = parseInt(c.body["convert-file"], 10) || 0;
  if (!c.convert_enabled) {
    c.warn.push("File conversion is disabled.");
    return;
  }
  let data = db.prepare("SELECT * FROM SentFiles WHERE id = ?").get(file_id);
  if (!data) {
    c.warn.push("The file is not found.");
    return;
  }
  // Files in other users' tags may be converted too; the outputs then cannot be removed
  // by this user, just like uploads there (the client asks for confirmation first).
  let available = C.get_conversions_for(c, data);
  if (available[conv_id] && available[conv_id].job) {
    c.warn.push("This conversion runs in the background: start it from the Convert menu.");
    return;
  }
  if (!available[conv_id]) {
    c.warn.push("This conversion is not available for the file.");
    return;
  }
  if (!C.is_file(abs(data.path))) {
    c.warn.push("The source file is missing on the server.");
    return;
  }
  let [ok, error] = await U.with_lock("dir:" + C.upload_root_of(data), () => C.run_conversion(c, conv_id, data));
  if (ok) {
    c.msg.push(c.conv_note ? c.conv_note : `${available[conv_id].label}: done.`);
  } else {
    c.warn.push(error);
    c.error_popups.push([`${available[conv_id].label} — ${data.name}: ${error}`, c.conv_errors.join("\n\n")]);
  }
}

// ---- links and tags (show-tags-list.php) ----
function process_link_add(c) {
  if (nonempty(c.body["link-url"]) && nonempty(c.body["link-name"])) {
    let url = String(c.body["link-url"]).trim();
    // Only web links (a javascript: URL would run in everybody's page).
    if (!/^(https?:\/\/|\/)/i.test(url)) {
      c.warn.push("The link must start with http://, https:// or /.");
      return;
    }
    db.prepare("INSERT INTO Links (name, url) VALUES (?, ?)").run(safe_str(c.body["link-name"]), safe_str(url));
  }
}
function process_link_remove(c) {
  if (nonempty(c.body["dellink-id"])) {
    db.prepare("DELETE FROM Links WHERE id = ?").run(parseInt(c.body["dellink-id"], 10) || 0);
  }
}
function show_links_list() {
  let o = "<h3>Links</h3><ul>";
  o += "<li class=\"action\"><a onclick=\"add_link()\">+ Add new link</a></li>";
  o += "<li class=\"action\"><a onclick=\"delete_link()\">− Delete link</a></li>";
  for (let data of db.prepare("SELECT * FROM Links").all()) {
    o += `<li><a href="${data.url}" target="_blank">(${data.id})${data.name}</a></li>`;
  }
  return o + "</ul>";
}
function show_tags_list(c, file_tag) {
  let o = "<h3>Tags</h3><ul>";
  o += "<li class=\"current\">";
  o += "<img class=\"tag-icon\" src=\"/favicon.ico\" alt=\"\">";
  o += `<a class="highlighting" href="/file-uploader/?tag=${encodeURIComponent(unsafe_str(file_tag))}">${file_tag}</a>`;
  o += "</li>";
  for (let data of db.prepare("SELECT DISTINCT tag FROM SentFiles WHERE tag != ? ORDER BY tag DESC").all(file_tag)) {
    // Files can be dragged onto a tag to move them there.
    let removable = is_removable_file(c, data.tag) ? "1" : "0";
    o += `<li class="drop-tag" data-drop-tag="${data.tag}" data-removable="${removable}">`;
    o += "<img class=\"tag-icon\" src=\"/favicon.ico\" alt=\"\">";
    o += `<a href="/file-uploader/?tag=${encodeURIComponent(unsafe_str(data.tag))}">${data.tag}</a>`;
    o += "</li>";
  }
  o += "<li class=\"action drop-tag\" data-drop-new-tag=\"1\"><a onclick=\"change_tag()\">+ Create a new tag</a></li>";
  if (c.auth.mode != "password") {
    o += "<li class=\"hide\"><a onclick=\"change_user_name()\">Change username</a></li>";
  }
  if (c.auth.authenticated) {
    o += "<li class=\"hide\"><a onclick=\"logout()\">Logout</a></li>";
  } else if (c.auth.mode != "simple") {
    o += "<li class=\"hide\"><a onclick=\"login()\">Login</a></li>";
  }
  if (c.admin) {
    o += "<li class=\"hide\"><a href=\"/admin/\" target=\"_blank\">Admin</a></li>";
  }
  return o + "</ul>";
}

// ---- backgrounds (show-backgrounds-list.php) ----
function process_backgrounds_set(c) {
  if (nonempty(c.body["background-set-url"])) {
    let url = String(c.body["background-set-url"]).trim();
    if (!/^(https?:\/\/|\/)/i.test(url)) {
      c.warn.push("The background must be an http://, https:// or / URL.");
      return false;
    }
    db.prepare("INSERT INTO Backgrounds (user_id, url, note) VALUES (?, ?, ?)").run(c.user_id, safe_str(url), safe_str(c.body["background-set-note"] ?? ""));
    c.res.redirect(303, full_url(c));
    return true;
  }
  return false;
}
function process_backgrounds_reset(c) {
  if (nonempty(c.body["background-reset"])) {
    let id = parseInt(c.body["background-reset"], 10) || 0;
    let data = db.prepare("SELECT * FROM Backgrounds WHERE id = ?").get(id);
    if (data) {
      if (data.user_id == c.user_id || c.admin) {
        db.prepare("DELETE FROM Backgrounds WHERE id = ?").run(id);
        c.msg.push("Specified background image is removed!");
      } else {
        c.warn.push("Specified background image is not yours");
      }
    } else {
      c.warn.push("Specified background image is not found");
    }
  }
}
function show_backgrounds_list() {
  let o = "<section class=\"panel panel-table\">";
  o += "<header class=\"panel-head\"><h1>Backgrounds</h1></header>";
  o += "<ul class=\"backgrounds-list list-head\"><li class=\"backgrounds-list-thumb\"></li><li class=\"backgrounds-list-user\">User</li><li class=\"backgrounds-list-url\">URL</li><li class=\"backgrounds-list-note\">Note</li><li class=\"backgrounds-list-command\"></li></ul>";
  for (let data of db.prepare("SELECT * FROM Backgrounds").all()) {
    let u = auth.user_by_id(data.user_id);
    let user = u ? u.name : "Unknown";
    o += "<ul class=\"backgrounds-list\">";
    o += `<li class="backgrounds-list-thumb"><img src="${data.url}" alt="" loading="lazy"></li>`;
    o += `<li class="backgrounds-list-user">${user}</li>`;
    o += `<li class="backgrounds-list-url"><a href="${data.url}" target="_blank" title="${data.url}">${data.url}</a></li>`;
    o += `<li class="backgrounds-list-note">${data.note ?? ""}</li>`;
    o += `<li class="backgrounds-list-command"><a class="btn btn-danger" onclick="background_reset(${data.id})">Remove</a></li>`;
    o += "</ul>";
  }
  return o + "</section>";
}

// ---- birthdays (show-birthdays-list.php) ----
function process_birthday(c) {
  if (nonempty(c.body["birthday-name"])) {
    let name = safe_str(c.body["birthday-name"]);
    let y = parseInt(c.body["birthday-year"], 10) || 0;
    let m = parseInt(c.body["birthday-month"], 10) || 0;
    let d = parseInt(c.body["birthday-day"], 10) || 0;
    let favorite = safe_str(c.body["birthday-favorite"] ?? "");
    if (y == 0 && m == 0 && d == 0) {
      if (db.prepare("SELECT id FROM Birthday WHERE user_name = ?").get(name)) {
        db.prepare("DELETE FROM Birthday WHERE user_name = ?").run(name);
        c.msg.push(`${name}'s birthday is deleted!`);
      } else {
        c.warn.push(`${name}'s birthday is not found`);
      }
    } else if (y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      if (name == c.user_name) {
        c.birth = { y, m, d, favorite };
      }
      if (!db.prepare("SELECT id FROM Birthday WHERE user_name = ?").get(name)) {
        db.prepare("INSERT INTO Birthday (user_name, year, month, day, favorite) VALUES (?, ?, ?, ?, ?)").run(name, y, m, d, favorite);
        c.msg.push(`${name}'s birthday is added!`);
      } else {
        db.prepare("UPDATE Birthday SET year = ?, month = ?, day = ?, favorite = ? WHERE user_name = ?").run(y, m, d, favorite, name);
        c.msg.push(`${name}'s birthday is updated!`);
      }
    } else {
      c.warn.push("Birthday update failed");
    }
  }
  let now = new Date();
  let today = (now.getMonth() + 1) * 100 + now.getDate();
  let this_year = [], next_year = [];
  for (let data of db.prepare("SELECT * FROM Birthday ORDER BY month, day").all()) {
    let month = parseInt(data.month, 10) || 0;
    let day = parseInt(data.day, 10) || 0;
    if (month > 0 && day > 0) {
      let date = month * 100 + day;
      if (date == today) {
        if (!("ajax" in c.query)) {
          c.notice.push([`Happy birthday ${data.user_name}!`, "/file-uploader/birthday-cake.gif"]);
        }
      } else if (date > today) {
        this_year.push([data.user_name, `${month}/${day}`]);
      } else {
        next_year.push([data.user_name, `${month}/${day}`]);
      }
    }
  }
  let next = this_year.concat(next_year);
  if (!("ajax" in c.query) && next.length > 0) {
    // Shown in turn with the server messages, in the toast under "Welcome ...".
    c.coming_up = `${next[0][0]}'s birthday, ${next[0][1]}, is coming up.`;
  }
}
function show_birthday_list_row(id = "", name = "", year = "", month = "", day = "", favorite = "") {
  let o = "<ul class=\"birthday-list\">";
  o += `<li class="birthday-list-id">${id}</li>`;
  o += `<li class="birthday-list-name">${name}</li>`;
  o += `<li class="birthday-list-year">${year}</li>`;
  o += `<li class="birthday-list-month">${month}</li>`;
  o += `<li class="birthday-list-day">${day}</li>`;
  o += `<li class="birthday-list-favorite">${favorite}</li>`;
  o += "<li class=\"birthday-list-command\">";
  if (year !== "" && month !== "" && day !== "") {
    // One dialog edits the birthday and the favorite.
    o += `<a class="btn" onclick="birthday_edit(${h(JSON.stringify(String(name)))}, ${h(JSON.stringify(`${year}-${month}-${day}`))}, ${h(JSON.stringify(String(favorite)))})">Edit</a>`;
  } else {
    o += "<a class=\"btn btn-primary\" onclick=\"birthday_edit('','','')\">Add birthday</a>";
  }
  o += "</li>";
  o += "<li class=\"birthday-list-remove\">";
  if (id !== "") {
    o += `<a class="btn btn-danger" onclick="birthday_edit(${h(JSON.stringify(String(name)))}, '', '', true)">Remove</a>`;
  }
  o += "</li></ul>";
  return o;
}
function show_birthday_list() {
  let o = "<section class=\"panel panel-table\">";
  o += "<header class=\"panel-head\"><h1>Birthdays</h1></header>";
  o += "<ul class=\"birthday-list list-head\"><li class=\"birthday-list-id\">#</li><li class=\"birthday-list-name\">Name</li><li class=\"birthday-list-year\">Year</li><li class=\"birthday-list-month\">M</li><li class=\"birthday-list-day\">D</li><li class=\"birthday-list-favorite\">Favorite</li><li class=\"birthday-list-command\"></li><li class=\"birthday-list-remove\"></li></ul>";
  for (let d of db.prepare("SELECT * FROM Birthday ORDER BY month, day").all()) {
    o += show_birthday_list_row(d.id, d.user_name, d.year ?? "", d.month ?? "", d.day ?? "", d.favorite ?? "");
  }
  o += show_birthday_list_row();
  return o + "</section>";
}

// ---- the files list ----
function file_kind_of(c, ext) {
  if (ext == "pdf") return "pdf";
  if (ext == "tex") return "tex";
  if (ext == "zip") return "zip";
  if (c.img_exts.includes(ext)) return "img";
  return "other";
}
function code_to_label(code) {
  let time = U.code_time(code);
  return time ? time.slice(0, 16) : code;
}
// When the file was added or last changed ("" when unknown).
function updated_of(data) {
  return data.updated_at || U.code_time(data.code) || "";
}
function newest(a, b) {
  return a > b ? a : b;
}
function show_convert_menu(c, data) {
  let conversions = C.get_conversions_for(c, data);
  if (Object.keys(conversions).length == 0) {
    return "";
  }
  let o = "<details class=\"menu\"><summary class=\"btn btn-accent\">Convert</summary><div class=\"menu-list\">";
  for (let [id, conv] of Object.entries(conversions)) {
    if (conv.job) {
      // Runs in the background with a progress bar (jobs.js).
      let opts = { kind: conv.job, file: data.id, name: unsafe_str(data.name) };
      if (conv.job == "slideshow") {
        let { images, audio } = C.slideshow_sources(c, data);
        opts.count = images.length;
        opts.audio = audio ? unsafe_str(audio.name) : "";
      }
      o += `<button type="button" onclick="open_job_dialog(${h(JSON.stringify(opts))}, this)">${conv.label}<small>runs in the background${conv.group ? " · uses every image of this upload" : " · may take long"}</small></button>`;
      continue;
    }
    let hint = conv.group ? "<small>uses every matching file of this upload</small>" : "";
    o += `<button type="button" onclick="file_convert(${data.id}, '${id}', this)">${conv.label}${hint}</button>`;
  }
  return o + "</div></details>";
}
// Rows of one upload as a tree: names from folder uploads contain "/" ("fig/a.png").
// Folders come first (natural order), then files; at the top level files keep the
// upload order. A chain of folders that only contain one folder is one row ("a/b/c").
function file_tree_rows(records) {
  let new_node = () => ({ dirs: new Map(), files: [], ids: [], updated: "" });
  let root = new_node();
  for (let rec of records) {
    let data = Object.assign({}, rec);
    let parts = data.name.split("/");
    data.base = parts.pop();
    let node = root;
    for (let part of parts) {
      if (!node.dirs.has(part)) {
        node.dirs.set(part, new_node());
      }
      node = node.dirs.get(part);
      node.ids.push(data.id);
      node.updated = newest(node.updated, updated_of(data));
    }
    node.files.push(data);
  }
  let rows = [];
  file_tree_emit(root, "", 0, rows);
  for (let row of rows) {
    if (row.type == "folder") {
      row.code = records[0].code;
    }
  }
  return rows;
}
function file_tree_emit(node, p, depth, rows) {
  let dirs = Array.from(node.dirs.entries()).sort((a, b) => U.natcasecmp(a[0], b[0]));
  for (let [name, child] of dirs) {
    let label = name;
    let full = p === "" ? label : `${p}/${label}`;
    while (child.files.length == 0 && child.dirs.size == 1) {
      let [k, v] = child.dirs.entries().next().value;
      label += `/${k}`;
      full += `/${k}`;
      child = v;
    }
    rows.push({ type: "folder", folder: full, dir: p, label, depth, ids: child.ids, updated_at: child.updated });
    file_tree_emit(child, full, depth + 1, rows);
  }
  let files = node.files.slice();
  if (depth > 0) {
    files.sort((a, b) => U.natcasecmp(a.base, b.base));
  }
  for (let data of files) {
    rows.push(Object.assign(data, { type: "file", dir: p, depth }));
  }
}
function show_files_list(c, show_trash, file_tag) {
  let active_count = db.prepare("SELECT COUNT(*) n FROM SentFiles WHERE stt = 1 AND tag = ?").get(file_tag).n;
  let trash_count = db.prepare("SELECT COUNT(*) n FROM SentFiles WHERE stt = 0 AND tag = ?").get(file_tag).n;
  let days = c.trash_retention_days;
  let records;
  if (show_trash) {
    records = db.prepare(`SELECT *, CAST((julianday(hidden_at, '+${days} days') - julianday('now', 'localtime')) * 24 AS INTEGER) AS purge_in_hours FROM SentFiles WHERE stt = 0 AND tag = ? ORDER BY id DESC`).all(file_tag);
  } else {
    records = db.prepare("SELECT * FROM SentFiles WHERE stt = 1 AND tag = ? ORDER BY id DESC").all(file_tag);
  }
  let files_count = records.length;
  let can_edit = is_removable_file(c, file_tag);
  let can_convert = c.convert_enabled;
  let files_url = h(temp_url(c, null, null, "trash"));
  let trash_url = h(temp_url(c, "trash", null, null));
  let o = `<section class="panel" data-view="${show_trash ? "trash" : "files"}">`;
  o += "<header class=\"panel-head\">";
  if (can_edit && files_count > 0) {
    o += "<input type=\"checkbox\" class=\"select-all\" title=\"Select all\" onchange=\"select_all(this)\">";
  }
  o += `<h1>${file_tag}</h1>`;
  o += "<nav class=\"tabs\">";
  o += `<a class="tab${show_trash ? "" : " is-active"}" href="${files_url}">Files <span>${active_count}</span></a>`;
  o += `<a class="tab${show_trash ? " is-active" : ""}" href="${trash_url}">Trash <span>${trash_count}</span></a>`;
  o += "</nav>";
  if (files_count > 0) {
    // Filter by name (file-uploader.js: set_file_filter). "/" focuses it.
    o += "<label class=\"file-filter\">";
    o += "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"M20 20l-4-4\"/></svg>";
    o += "<input type=\"search\" id=\"file-filter\" placeholder=\"Filter by name\" autocomplete=\"off\" spellcheck=\"false\" aria-label=\"Filter files by name\" oninput=\"set_file_filter(this.value)\" onkeydown=\"file_filter_key(event)\">";
    o += "<span class=\"file-filter-count\" aria-live=\"polite\"></span>";
    o += "<kbd title=\"Press / to search\">/</kbd>";
    o += "</label>";
  }
  if (can_edit) {
    o += "<div class=\"bulk-actions\"><span class=\"bulk-count\"></span>";
    if (show_trash) {
      o += "<button type=\"button\" class=\"btn\" onclick=\"bulk_action('files-restore')\">Restore</button>";
      o += "<button type=\"button\" class=\"btn btn-danger\" onclick=\"bulk_action('files-purge')\">Delete permanently</button>";
    } else {
      o += "<button type=\"button\" class=\"btn\" title=\"Zip the selected files into one ZIP\" onclick=\"bulk_action('files-pack')\">Pack</button>";
      o += "<button type=\"button\" class=\"btn btn-danger\" onclick=\"bulk_action('files-trash')\">Move to trash</button>";
    }
    o += "</div>";
  }
  o += "</header>";
  if (show_trash) {
    o += `<p class="panel-note">Files in the trash are deleted permanently ${days} days after they were moved here.</p>`;
  }
  if (files_count == 0) {
    if (show_trash) {
      o += "<p class=\"empty\">The trash is empty.</p>";
    } else {
      o += "<p class=\"empty\">No files yet. Drop files anywhere on this page, paste with <kbd>Ctrl</kbd>+<kbd>V</kbd>, or use <b>Upload</b>.</p>";
    }
  }
  // Keep the files of one upload (code) together, last changed upload first, so a bracket
  // on the left can mark each upload. Files from folder uploads are shown as a tree.
  let by_code = new Map();
  for (let data of records) {
    if (!by_code.has(data.code)) by_code.set(data.code, []);
    by_code.get(data.code).push(data);
  }
  let rows = [];
  let last_change = files => files.map(updated_of).reduce(newest, "");
  let uploads = Array.from(by_code.values(), files => ({ files, updated: last_change(files) }));
  uploads.sort((a, b) => (a.updated < b.updated ? 1 : (a.updated > b.updated ? -1 : 0)));
  for (let { files: code_files } of uploads) {
    let group = file_tree_rows(code_files);
    let n = group.length;
    // Files the collapsed upload hides: all but the first row (or its folder).
    let first = group[0];
    let hidden_count = code_files.length - (first.type == "folder" ? first.ids.length : 1);
    group.forEach((row, i) => {
      row.rail = n == 1 ? "single" : (i == 0 ? "start" : (i == n - 1 ? "end" : "mid"));
      row.first = i == 0;
      row.code_count = code_files.length;
      row.hidden_count = hidden_count;
      rows.push(row);
    });
  }
  o += "<ul class=\"file-list\">";
  for (let data of rows) {
    let depth = parseInt(data.depth, 10);
    let dir_attr = h(data.dir);
    let classes = `file-row rail-${data.rail}` + (data.first ? " code-first" : "") + (data.type == "folder" ? " folder-row" : "");
    // The time of this file (of the newest file in a folder); the upload date is its hint.
    let uploaded = code_to_label(data.code);
    let date = updated_of(data).slice(0, 16) || uploaded;
    if (can_edit) {
      // Clicking the date selects every file of that upload (same code).
      date = `<button type="button" class="code-select" title="Uploaded ${uploaded}. Click to select all files of this upload" onclick="select_code(this)" onmouseenter="code_highlight(this)" onmouseleave="code_highlight(null)" onfocus="code_highlight(this)" onblur="code_highlight(null)">${date}</button>`;
    } else {
      date = `<span title="Uploaded ${uploaded}">${date}</span>`;
    }
    if (data.type == "folder") {
      let folder_attr = h(data.folder);
      let ids = data.ids.join(",");
      let draggable = can_edit ? " draggable=\"true\" title=\"Drag onto a tag in the sidebar to move the folder\"" : "";
      o += `<li class="${classes}" style="--depth:${depth}" data-code="${data.code}" data-uploaded="${uploaded}" data-dir="${dir_attr}" data-folder="${folder_attr}" data-ids="${ids}"${draggable}>`;
      if (can_edit) {
        o += `<input type="checkbox" class="folder-check" onclick="folder_check_click(event, this)" aria-label="Select the folder ${data.label}">`;
      }
    } else {
      let draggable = can_edit ? " draggable=\"true\" title=\"Drag onto a tag in the sidebar to move\"" : "";
      o += `<li class="${classes}" style="--depth:${depth}" data-code="${data.code}" data-uploaded="${uploaded}" data-dir="${dir_attr}" data-id="${data.id}" data-name="${data.name}"${draggable}>`;
      if (can_edit) {
        o += `<input type="checkbox" class="file-check" value="${data.id}" onclick="file_check_click(event, this)" aria-label="Select ${data.name}">`;
      }
    }
    // Bracket marking one upload: click it to select the whole upload; the toggle on
    // its first row collapses the upload to that row.
    let rail_events = can_edit ? ` onclick="select_code(this)" onmouseenter="code_highlight(this)" onmouseleave="code_highlight(null)" title="Select all ${data.code_count} files of this upload"` : "";
    o += `<span class="code-rail"${rail_events}>`;
    if (data.first && data.hidden_count > 0) {
      o += `<button type="button" class="rail-toggle" onclick="event.stopPropagation(); toggle_code(this)" title="Collapse / expand this upload" data-hidden="+${data.hidden_count}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>`;
    }
    o += "</span>";
    if (depth > 0) {
      o += "<span class=\"tree-indent\" aria-hidden=\"true\"></span>";
    }
    if (data.type == "folder") {
      let meta = `${plural_files(data.ids.length)} &middot; ${date}`;
      if (data.dir !== "") {
        // Where this folder is, for trees deeper than the indentation can show.
        meta = `in ${data.dir} &middot; ${meta}`;
      }
      o += "<button type=\"button\" class=\"file-badge kind-dir folder-toggle\" onclick=\"toggle_folder(this, event)\" title=\"Open / close (Alt+click: with all subfolders)\">";
      o += "<svg class=\"chevron\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M9 6l6 6-6 6\"/></svg>";
      o += "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\"/></svg>";
      o += "</button>";
      o += "<div class=\"file-main\">";
      o += `<button type="button" class="file-name folder-name" onclick="toggle_folder(this, event)" title="${data.folder}/">${data.label}/</button>`;
      o += `<span class="file-meta">${meta}</span>`;
      o += "</div><div class=\"file-actions\">";
      if (show_trash && can_edit) {
        o += `<button type="button" class="btn" onclick="files_action('files-restore', [${data.ids.join(",")}])">Restore</button>`;
      }
      o += "</div></li>";
      continue;
    }
    let file_ext = ext_of(data.name);
    let kind = file_kind_of(c, file_ext);
    let ext_label = file_ext == "" ? "FILE" : file_ext.toUpperCase();
    let meta = `#${data.id} &middot; ${date}`;
    if (show_trash && data.purge_in_hours !== undefined && data.purge_in_hours !== null) {
      let hours = Math.max(0, parseInt(data.purge_in_hours, 10));
      meta += " &middot; deleted in " + (hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours} h`);
    }
    let url = h(U.file_url(data.path));
    o += `<span class="file-badge kind-${kind}">${ext_label}</span>`;
    o += "<div class=\"file-main\">";
    // Browsers cannot show tif/heic/eps, so only these get a hover preview.
    let preview = ["png", "jpg", "jpeg", "jfif", "gif", "webp", "bmp", "svg", "avif"].includes(file_ext) ? ` data-preview="${url}"` : "";
    o += `<a class="file-name" href="${url}" target="_blank" title="${data.name}"${preview}>${data.base}</a>`;
    o += `<span class="file-meta">${meta}</span>`;
    o += "</div><div class=\"file-actions\">";
    if (show_trash) {
      if (can_edit) {
        o += `<button type="button" class="btn" onclick="files_action('files-restore', [${data.id}])">Restore</button>`;
      }
    } else {
      if (can_convert) {
        o += show_convert_menu(c, data);
      }
      if (can_edit) {
        o += `<button type="button" class="btn btn-icon file-rename" onclick="open_rename_dialog(${data.id}, ${h(JSON.stringify(unsafe_str(data.base)))}, this)" title="Rename" aria-label="Rename ${data.base}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg></button>`;
      }
      if (c.img_exts.includes(file_ext)) {
        o += `<button type="button" class="btn" onclick="set_background(${h(JSON.stringify(U.file_url(data.path)))})">Set bg</button>`;
      } else if (c.convert_enabled && file_ext == "tex") {
        o += `<a class="btn" href="/latex-editor/?code=${encodeURIComponent(data.code)}&amp;top_level=${encodeURIComponent(unsafe_str(data.name))}" target="_blank">Editor</a>`;
      }
    }
    o += "</div></li>";
  }
  o += "</ul></section>";
  return o;
}
function show_body(c, show_trash, file_tag) {
  if ("birthday" in c.query) {
    return show_birthday_list();
  } else if ("background-reset" in c.query) {
    return show_backgrounds_list();
  }
  return show_files_list(c, show_trash, file_tag);
}

function icon(name) {
  const paths = {
    upload: '<path d="M12 16V4m0 0-5 5m5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5m0-5-2 2m2-2 2 2"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
    images: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
    download: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
    megaphone: '<path d="M4 10v4a1 1 0 0 0 1 1h3l6 4V5L8 9H5a1 1 0 0 0-1 1z"/><path d="M17.5 9a4 4 0 0 1 0 6"/><path d="M8 15l1 5h2.5l-1-5"/>',
    cake: '<path d="M4 20V13a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7"/><path d="M2 20h20M4 15c2 1.5 4 1.5 6 0s4-1.5 6 0 4 1.5 4 0"/><path d="M12 11V7m0-4 1 2-1 2-1-2z"/>',
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
}

// ---- the request ----
async function handle(req, res) {
  let c = make_context(req, res);
  let a = c.auth;
  try {
    process_user_name(c);
    process_user_email(c);
    load_birthday(c);
    if (!("ajax" in c.query) && !a.user_unset) {
      c.welcome = `Welcome ${a.user_name}` + (c.admin ? " [admin]" : "");
    }
    let background_url = pick_background(a, "allbg" in c.query);

    let file_tag = nonempty(c.query.tag) ? U.safe_tag(c.query.tag) : "";
    if (file_tag === "") {
      // A browser without a user name is "public" until a name is set.
      file_tag = a.user_name;
    }
    // ?code= uploads into an existing upload (used by the LaTeX editor, which embeds
    // this page with &embed).
    let code = null;
    if (nonempty(c.query.code)) {
      let given = safe_str(c.query.code);
      if (U.is_code(given)) {
        code = given;
        c.convert_enabled = false;
        // Store files where the LaTeX editor looks for them: files/<tag of the code>/<code>.
        let data = db.prepare("SELECT tag FROM SentFiles WHERE code = ?").get(code);
        if (data) {
          file_tag = data.tag;
        }
        if (!("embed" in c.query)) {
          c.msg.push(`The File upload code is manually specified as ${code}.`);
          c.msg.push("You cannot convert files in this mode.");
        }
      } else {
        c.warn.push("The upload code is invalid and was ignored.");
      }
    }
    // Files dropped on a file or folder of the list are added to that upload
    // (upload-into); the second and later requests of a large (folder) upload continue
    // the same upload (upload-code). Either must be an upload of this tag.
    let has_files = (req.files || []).length > 0;
    for (let key of ["upload-code", "upload-into"]) {
      if (code === null && nonempty(c.body[key]) && has_files) {
        let given = safe_str(c.body[key]);
        if (U.is_code(given) && db.prepare("SELECT tag FROM SentFiles WHERE code = ? AND tag = ?").get(given, file_tag)) {
          code = given;
        }
        if (code === null && key == "upload-into") {
          c.warn.push("The upload to add the files to was not found; they were uploaded as a new upload.");
        }
      }
    }
    let show_trash = "trash" in c.query;
    let background_reset_url = "background-reset" in c.query ? temp_url(c, null, null, "background-reset") : temp_url(c, "background-reset");
    let birthday_url = "birthday" in c.query ? temp_url(c, null, null, "birthday") : temp_url(c, "birthday");

    if (process_backgrounds_set(c)) {
      return;
    }
    process_backgrounds_reset(c);
    await process_files_pack(c, file_tag);
    await process_files_sent(c, file_tag, code);
    await process_files_convert(c);
    maintain_trash(c);
    process_files_bulk(c);
    process_files_move(c);
    process_link_add(c);
    process_link_remove(c);
    process_birthday(c);

    if ("ajax" in c.query) {
      let data = { msg: c.msg, warn: c.warn, notice: c.notice, error: c.error_popups, upload_code: c.upload_code, server_messages: M.all() };
      res.set("Cache-Control", "no-store");
      res.type("html").send(show_body(c, show_trash, file_tag) + `<div id='ajax-messages' style='display:none;' data-messages='${h(JSON.stringify(data))}'></div>`);
      return;
    }

    let js_init = "", js_onload = "";
    js_onload += `show_background(${U.js(background_url)});`;
    js_init += `reload_span = ${c.reload_time};`;
    if (c.reload_time > 0) {
      js_onload += "setup_next_reload();";
    }
    js_onload += "jobs_start();";
    js_onload += "document.body.ondragover = upload_dragover;";
    js_onload += "document.body.ondrop = file_uploader_screen;";
    js_onload += "document.body.onmouseover = hide_upload_screen;";
    js_onload += "document.body.ondragleave = function(e){if (!e.relatedTarget) hide_upload_screen();};";
    // The profile dialog (user name, birthday and favorite) and when it opens by itself:
    // to set a name, or to fill in a missing birthday.
    let b = c.birth;
    let profile = {
      name: a.user_unset ? "" : unsafe_str(a.user_name),
      unset: a.user_unset,
      birthday: b.y > 0 && b.m > 0 && b.d > 0 ? `${U.pad(b.y, 4)}-${U.pad(b.m)}-${U.pad(b.d)}` : "",
      favorite: unsafe_str(b.favorite),
      names: [],
      locked: a.mode == "password",
      // Signed in with a password: the e-mail address can be changed (and is asked for).
      signed_in: a.authenticated,
      email: a.authenticated ? (a.user.email || "") : "",
      // Users that need a password sign-in, and where to apply for a new account.
      protected: [],
      apply_url: a.mode != "simple" && setting("allow_applications") == "1" ? "/signup" : "",
      // Without mail: any name can be entered (a new one makes the user), no passwords.
      simple: a.mode == "simple",
    };
    if (a.mode != "password") {
      let rows = db.prepare("SELECT DISTINCT name, password_hash IS NOT NULL AS protected FROM Users WHERE name != 'public' AND startup_admin = 0 ORDER BY name").all();
      profile.names = rows.map(r => unsafe_str(r.name));
      profile.protected = a.mode == "simple" ? [] : rows.filter(r => r.protected).map(r => unsafe_str(r.name));
    }
    js_init += `profile = ${U.js(profile)};`;
    if (!c.public_mode) {
      if (a.user_unset) {
        js_onload += "open_profile({ auto: true });";
      } else if (a.authenticated && !a.user.email) {
        js_onload += "open_profile({ auto: true, focus: \"email\" });";
      } else if (a.user_name != "public" && profile.birthday == "") {
        js_onload += "open_profile({ auto: true, focus: \"birthday\" });";
      }
    }
    js_init += `is_removable_tag = ${is_removable_file(c, file_tag) ? "true" : "false"};`;
    js_init += `user_name = ${U.js(a.user_name)};`;
    // Large uploads are split into requests that stay under these limits.
    js_init += `upload_max_files = ${Math.max(1, config.max_upload_files)};`;
    js_init += `upload_max_bytes = ${config.max_upload_bytes};`;
    // "Welcome ...", under it one toast with the coming birthday and the server messages
    // in turn, then the messages of this request.
    if (c.welcome) js_onload += `add_welcome(${U.js(c.welcome)});`;
    if (c.coming_up) js_init += `coming_up_html = ${U.js(c.coming_up)};`;
    js_onload += `sync_server_messages(${U.js(M.all())});`;
    for (let m of c.msg) js_onload += `add_message(${U.js(m)});`;
    for (let w of c.warn) js_onload += `add_warning(${U.js(w)});`;
    for (let n of c.notice) js_onload += `add_notice(${U.js(n[0])}, ${U.js(n[1])}, 0);`;
    for (let e of c.error_popups) js_onload += `show_error_popup(${U.js(e[0])}, ${U.js(e[1])});`;

    res.set("Cache-Control", "no-store");
    if ("embed" in c.query) {
      // Embedded upload button (LaTeX editor): only file drop handling, no messages.
      js_init += "embed_mode = true;";
      js_onload = "document.body.ondragover = upload_dragover;";
      js_onload += "document.body.ondrop = file_uploader_screen;";
      js_onload += "document.body.ondragleave = function(e){if (!e.relatedTarget) document.getElementById(\"file-uploader-screen\").style[\"display\"] = \"none\";};";
      for (let w of c.warn) js_onload += `add_warning(${U.js(w)});`;
      res.type("html").send(embed_page(c, js_init, js_onload));
      return;
    }
    res.type("html").send(full_page(c, { js_init, js_onload, file_tag, show_trash, background_reset_url, birthday_url }));
  } finally {
    // Uploaded files that were not moved into place.
    for (let f of req.files || []) {
      fs.rm(f.path, { force: true }, () => {});
    }
  }
}

function embed_page(c, js_init, js_onload) {
  return `<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="utf-8">
    <title>Upload</title>
    <link rel="stylesheet" href="/file-uploader/file-uploader.css">
    <script type="text/javascript" src="/file-uploader/file-uploader.js"></script>
    <script type="text/javascript">
      ${js_init}
      window.onload = function() {
        ${js_onload}
      }
    </script>
  </head>
  <body class="embed">
    <div id="info" hidden><ul></ul></div>
    <div id="notice" hidden><p></p></div>
    <div id="busy" role="status"><span class="spinner"></span><span id="busy-text"></span></div>
    <div id="preview" hidden><img alt=""><span></span></div>
    <div id="error-popup" hidden><h2 id="error-popup-title"></h2><pre id="error-popup-detail"></pre></div>
    <div id="file-uploader-screen">
      <label class="overlap">
        <span class="drop-hint">${icon("upload")}<span>Drop</span></span>
        <input type="file" id="file-uploader-screen-selector" class="contents" name="files[]" multiple>
      </label>
    </div>
    <form id="file-uploader-form" method="POST" enctype="multipart/form-data" action="${h(full_url(c))}">
      <label id="file-uploader-form-label" class="tb-btn tb-primary" title="Upload files into this LaTeX project (or drop them here)">
        ${icon("upload")}<span>Upload</span>
        <input type="file" id="file-uploader-selector" name="files[]" multiple>
      </label>
    </form>
    <div id="body" hidden></div>
  </body>
</html>`;
}

function full_page(c, v) {
  let a = c.auth;
  let on_birthday = "birthday" in c.query;
  let on_backgrounds = "background-reset" in c.query;
  let user_button = a.user_unset
    ? `<a class="tb-btn tb-primary" onclick="open_profile()" title="Set the user name of this browser">${icon("user")}<span>Set your name</span></a>`
    : `<a class="tb-btn" onclick="open_profile()" title="Your name, birthday and favorite (this browser)"><span class="tb-avatar" aria-hidden="true">${h(Array.from(unsafe_str(a.user_name))[0] || "")}</span><span>${a.user_name}</span></a>`;
  return `<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>File uploader</title>
    <link rel="icon" href="/favicon.ico">
    <link rel="stylesheet" href="/file-uploader/file-uploader.css">
    <script type="text/javascript" src="/file-uploader/file-uploader.js"></script>
    <script type="text/javascript">
      ${v.js_init}
      window.onload = function() {
        ${v.js_onload}
        // Mark initial messages as system messages to prevent them from being cleared
        document.querySelectorAll('#info ul li').forEach(li => li.classList.add('system-msg'));
      }
    </script>
  </head>
  <body>
    <div id="info"><ul></ul></div>
    <div id="notice"><p></p></div>
    <div id="preview" aria-hidden="true"><img alt=""><span></span></div>
    <div id="drag-ghost" aria-hidden="true"></div>
    <div id="busy" role="status" aria-live="polite"><span class="spinner"></span><span id="busy-text">Working...</span></div>
    <div id="error-popup" role="alertdialog" aria-modal="true" aria-labelledby="error-popup-title">
      <div class="error-popup-box">
        <h2 id="error-popup-title">Error</h2>
        <pre id="error-popup-detail"></pre>
        <div class="error-popup-actions">
          <button type="button" class="btn" onclick="copy_error_popup()">Copy</button>
          <button type="button" class="btn btn-primary" onclick="close_error_popup()">Close</button>
        </div>
      </div>
    </div>
    <div id="file-uploader-screen">
      <label class="overlap">
        <span class="drop-hint">${icon("upload")}<span>Drop files or folders to upload</span></span>
        <input type="file" id="file-uploader-screen-selector" class="contents" name="files[]" multiple>
      </label>
    </div>
    <div id="side-bar">
      <div class="logo">
        <a href="/file-uploader/">
          <img src="/file-uploader/logo.png" alt="File uploader">
        </a>
      </div>
      <div class="tags-list">
        ${show_tags_list(c, v.file_tag)}
        ${show_links_list()}
      </div>
    </div>
    <div id="top-bar">
      <ul>
        <li>
          <form id="file-uploader-form" method="POST" enctype="multipart/form-data" action="${h(full_url(c))}">
            <label id="file-uploader-form-label" class="tb-btn tb-primary">
              ${icon("upload")}<span>Upload</span>
              <input type="file" id="file-uploader-selector" name="files[]" multiple>
            </label>
          </form>
        </li>
        <li>
          <label class="tb-btn" title="Upload a folder; its subfolders are kept (you can also drop folders on the page)">
            ${icon("folder")}<span>Folder</span>
            <input type="file" id="folder-uploader-selector" webkitdirectory multiple>
          </label>
        </li>
        <li>
          <a class="tb-btn" onclick="open_job_dialog({ kind: 'url-video' })" title="Save a video (YouTube and other sites) or an image from its URL">
            ${icon("download")}<span>Save from URL</span>
          </a>
        </li>
        <li class="tb-sep"></li>
        <li>
          <a class="tb-btn" onclick="set_background()" title="Add a background image by URL">
            ${icon("image")}<span>Add background</span>
          </a>
        </li>
        <li>
          <a class="tb-btn${on_backgrounds ? " is-active" : ""}" href="${h(v.background_reset_url)}">
            ${icon("images")}<span>Backgrounds</span>
          </a>
        </li>
        <li>
          <a class="tb-btn${on_birthday ? " is-active" : ""}" href="${h(v.birthday_url)}">
            ${icon("cake")}<span>Birthdays</span>
          </a>
        </li>
        ${M.can_edit(a) ? `<li>
          <a class="tb-btn" onclick="open_messages_dialog()" title="Messages shown to everybody on this page">
            ${icon("megaphone")}<span>Messages</span>
          </a>
        </li>` : ""}
        <li class="tb-user">
          ${user_button}
        </li>
      </ul>
    </div>
    <div id="body">
      ${show_body(c, v.show_trash, v.file_tag)}
    </div>
  </body>
</html>`;
}

module.exports = { handle, rename, pick_background, is_removable_file, remove_file_record, prune_upload_dir };
