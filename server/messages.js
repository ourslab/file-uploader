// Server messages: lines an administrator writes for everybody (a maintenance notice,
// a deadline), shown on every page of the uploader among its other messages until they
// are removed. In the simple mode (no passwords) anybody may add and remove them.
// A message may hold one URL (a link: touching the message opens it).
//
//   GET  /file-uploader/messages?api=1             { messages, can_edit }
//   POST /file-uploader/messages?api=1             text, kind (msg | warn)
//   POST /file-uploader/messages/:id/delete?api=1
"use strict";
const { db } = require("./db");

const KINDS = ["msg", "warn"];
const MAX_LENGTH = 500;
const MAX_COUNT = 50;
// A URL in a message (kept in step with URL_PATTERN in file-uploader.js): http(s)://
// up to a space, a quote, a bracket or Japanese punctuation. A message may hold one.
const URL_PATTERN = /https?:\/\/[^\s<>"'`、。，．「」『』（）()［］【】]+/g;
const MAX_URLS = 1;

function can_edit(a) {
  return !!a && (a.admin || a.mode == "simple");
}
// Oldest first, as they are shown.
function all() {
  return db.prepare("SELECT id, text, kind, created_by, created_at FROM ServerMessages ORDER BY id").all()
    .map(r => ({ id: r.id, text: r.text, kind: KINDS.includes(r.kind) ? r.kind : "msg", created_by: r.created_by || "", created_at: r.created_at || "" }));
}
function reply(req, res) {
  res.set("Cache-Control", "no-store");
  res.json({ messages: all(), can_edit: can_edit(req.auth) });
}
function refuse(res, message, status = 400) {
  res.status(status).json({ error: message });
}

function list(req, res) {
  reply(req, res);
}
function add(req, res) {
  if (!can_edit(req.auth)) {
    return refuse(res, "サーバメッセージを追加できるのは管理者だけです。", 403);
  }
  let b = req.body || {};
  // One line or a few: control characters but newlines and tabs are dropped.
  let text = String(b.text ?? "").replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim();
  if (text === "") {
    return refuse(res, "メッセージを入力してください。");
  }
  if (Array.from(text).length > MAX_LENGTH) {
    return refuse(res, `メッセージは ${MAX_LENGTH} 文字までです。`);
  }
  if ((text.match(URL_PATTERN) || []).length > MAX_URLS) {
    return refuse(res, `URL は 1 つのメッセージに ${MAX_URLS} つまでです。`);
  }
  if (db.prepare("SELECT COUNT(*) n FROM ServerMessages").get().n >= MAX_COUNT) {
    return refuse(res, `サーバメッセージは ${MAX_COUNT} 件までです。古いものを削除してください。`);
  }
  let kind = KINDS.includes(String(b.kind)) ? String(b.kind) : "msg";
  let a = req.auth;
  db.prepare("INSERT INTO ServerMessages (text, kind, created_by) VALUES (?, ?, ?)").run(text, kind, a.user ? a.user_name : "");
  reply(req, res);
}
function remove(req, res) {
  if (!can_edit(req.auth)) {
    return refuse(res, "サーバメッセージを削除できるのは管理者だけです。", 403);
  }
  db.prepare("DELETE FROM ServerMessages WHERE id = ?").run(parseInt(req.params.id, 10) || 0);
  reply(req, res);
}

module.exports = { all, can_edit, list, add, remove };
