"use strict";
const { exec, execFile } = require("child_process");

// Values in the database and file names on disk are stored escaped like this (as the
// PHP version did), so they can be put into HTML as they are.
function safe_str(str) {
  let rep = unsafe_str(String(str ?? ""));
  rep = rep.split(" ").join("_");
  rep = rep.split("&").join("&amp;");
  rep = rep.split('"').join("&quot;");
  rep = rep.split("'").join("&apos;");
  rep = rep.split("\\").join("&#092;");
  rep = rep.split("<").join("&lt;");
  rep = rep.split(">").join("&gt;");
  return rep;
}
function unsafe_str(str) {
  let rep = String(str ?? "");
  rep = rep.split("&#092;").join("\\");
  rep = rep.split("&quot;").join('"');
  rep = rep.split("&apos;").join("'");
  rep = rep.split("&lt;").join("<");
  rep = rep.split("&gt;").join(">");
  rep = rep.split("&amp;").join("&");
  return rep;
}
// A relative path inside an upload ("dir/sub/name.ext", from a folder upload), made
// safe segment by segment. Empty, "." and ".." segments are dropped, so the result
// never leaves the upload directory. Returns "" when nothing is left.
function safe_rel_path(p) {
  let parts = [];
  for (let part of String(p ?? "").replace(/\\/g, "/").split("/")) {
    part = part.trim();
    if (part === "" || part === "." || part === "..") {
      continue;
    }
    parts.push(safe_str(part));
  }
  return parts.slice(-32).join("/");
}
// A tag (= a folder under files/): one safe path segment.
function safe_tag(tag) {
  let t = safe_str(String(tag ?? "").trim()).replace(/[\/]/g, "").replace(/&#092;/g, "");
  if (t === "." || t === "..") {
    return "";
  }
  return t;
}
const CODE_RE = /^[0-9]{14}$|^[0-9A-Za-z]{3}-[0-9A-Za-z]{3}-[0-9A-Za-z]{3}$/;
function is_code(code) {
  return CODE_RE.test(String(code ?? ""));
}
function h(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
// JSON for a <script> block.
function js(value) {
  return JSON.stringify(value ?? null).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function pad(n, w = 2) {
  return String(n).padStart(w, "0");
}
// date("YmdHis") in the server time zone.
function now_code(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
// "YYYY-MM-DD HH:MM:SS" in the server time zone, as datetime('now', 'localtime').
function time_stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
// The time in an upload code (YYYYmmddHHMMSS) as a time stamp; null for other codes.
function code_time(code) {
  let m = String(code).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : null;
}
function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
// escapeshellarg
function q(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}
// URL of a stored file ("files/<tag>/<code>/<name>"); the names on disk are the escaped
// names, so each segment is URL-encoded.
function file_url(p) {
  return "/file-uploader/" + String(p).split("/").map(encodeURIComponent).join("/");
}
function ext_of(name) {
  let base = String(name).split("/").pop();
  let i = base.lastIndexOf(".");
  return i > 0 || (i == 0 && base.length > 1) ? base.slice(i + 1).toLowerCase() : "";
}
// pathinfo(PATHINFO_FILENAME)
function stem_of(name) {
  let base = String(name).split("/").pop();
  let i = base.lastIndexOf(".");
  return i > 0 ? base.slice(0, i) : (i == 0 ? "" : base);
}
function dirname_of(name) {
  let i = String(name).lastIndexOf("/");
  return i < 0 ? "." : name.slice(0, i);
}
// Run a shell command in cwd. Resolves to { status, output }.
function run(cmd, cwd, timeout = 0) {
  return new Promise(resolve => {
    exec(cmd, { cwd, maxBuffer: 64 * 1024 * 1024, timeout, shell: "/bin/sh" }, (err, stdout, stderr) => {
      let status = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ status, output: String(stdout ?? "") + String(stderr ?? "") });
    });
  });
}
function run_file(file, args, cwd) {
  return new Promise(resolve => {
    execFile(file, args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      let status = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ status, output: String(stdout ?? "") + String(stderr ?? "") });
    });
  });
}
// One job at a time per key (e.g. per upload directory), like flock in PHP.
const locks = new Map();
async function with_lock(key, fn) {
  let prev = locks.get(key) || Promise.resolve();
  let release;
  let mine = new Promise(r => (release = r));
  let chain = prev.then(() => mine);
  locks.set(key, chain);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === chain) {
      locks.delete(key);
    }
  }
}
function plural_files(n) {
  return n == 1 ? "1 file" : `${n} files`;
}
function parse_ids(str) {
  let ids = [];
  for (let id of String(str ?? "").split(",")) {
    id = parseInt(id, 10);
    if (id > 0 && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}
// strnatcasecmp
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
function natcasecmp(a, b) {
  return collator.compare(String(a), String(b));
}

module.exports = {
  safe_str, unsafe_str, safe_rel_path, safe_tag, is_code, h, js, pad, now_code, time_stamp, code_time, sleep, q,
  file_url, ext_of, stem_of, dirname_of, run, run_file, with_lock, plural_files, parse_ids, natcasecmp,
};
