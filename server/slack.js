// Slack archive viewer (port of slack-archiver/slack-archiver.php).
"use strict";
const crypto = require("crypto");
const { db } = require("./db");
const U = require("./util");
const { pick_background } = require("./uploader");
const { h, safe_str, unsafe_str } = U;

function file_type_icon(ext) {
  const kinds = [
    ["#e5484d", ["pdf"]],
    ["#0d8a7b", ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "heic", "tif", "tiff", "eps", "ico"]],
    ["#8e4ec6", ["mp4", "mov", "avi", "mkv", "webm", "m4v", "wmv"]],
    ["#d6409f", ["mp3", "wav", "m4a", "aac", "flac", "ogg"]],
    ["#8a6d5f", ["zip", "gz", "tgz", "tar", "7z", "rar", "bz2", "xz"]],
    ["#2b8a3e", ["xls", "xlsx", "xlsm", "csv", "tsv", "ods", "numbers"]],
    ["#d9590c", ["ppt", "pptx", "key", "odp"]],
    ["#3e63dd", ["doc", "docx", "odt", "rtf", "pages"]],
    ["#0479d1", ["tex", "bib", "sty", "cls", "py", "js", "ts", "c", "h", "cpp", "hpp", "java", "m", "r", "sh", "php", "html", "css", "json", "xml", "yml", "yaml", "ipynb", "go", "rs"]],
    ["#6b6f7a", ["txt", "md", "log", "out"]],
  ];
  let color = "#6b6f7a";
  for (let [col, exts] of kinds) {
    if (exts.includes(ext)) {
      color = col;
      break;
    }
  }
  // The extension in a rounded box in the colour of its kind ("FILE" without one).
  let label = ext === "" ? "FILE" : h(Array.from(ext).slice(0, 4).join("").toUpperCase());
  return `<span class="message-file-ext" style="background-color: ${color};">${label}</span>`;
}
function slack_avatar(user, user_id, icons) {
  let url = icons[user] ?? icons[user_id] ?? null;
  if (url !== null) {
    return `<img class="message-avatar" src="${url}" alt="" loading="lazy">`;
  }
  let letter = h(Array.from(String(user ?? ""))[0] || "");
  let color = crypto.createHash("md5").update(String(user ?? "")).digest("hex").slice(0, 6);
  return `<div class="message-avatar" style="background-color: #${color};">${letter}</div>`;
}
function render_message(m, cls, icons, users_map) {
  let user_id = Object.keys(users_map).find(k => users_map[k] === m.user) || "";
  let stamp = `${m.date}_${m.time}`;
  let display_time = String(m.time ?? "").slice(0, 5);
  let o = `<div class="${cls}" id="${h(stamp)}">`;
  o += `<div class="message-gutter">${slack_avatar(m.user, user_id, icons)}</div>`;
  o += "<div class=\"message-content\"><div class=\"message-header\">";
  o += `<span class="message-name">${h(unsafe_str(m.user))}</span>`;
  o += `<span class="message-timestamp"><a href="/slack-archiver/#${h(stamp)}">${h(m.date)} ${h(display_time)}</a></span>`;
  o += "</div>";
  if (m.text !== "") {
    // Plain text here; quotes, lists, code and links are formatted by slack-archiver.js.
    let text = m.text;
    for (let [uid, uname] of Object.entries(users_map)) {
      text = text.split(`<@${uid}>`).join(`@${uname}`);
    }
    o += `<div class="message-text" data-mrkdwn>${h(unsafe_str(text))}</div>`;
  }
  // Attachments sit side by side under the text.
  if (m.files.length > 0) {
    o += "<div class=\"message-files\">";
    for (let file of m.files) {
      let url = h("/slack-archiver/" + String(file.data ?? "").split("/").map(encodeURIComponent).join("/"));
      let name = safe_str(file.name);
      let ext = U.ext_of(unsafe_str(name));
      let image = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(ext);
      let cls2 = image ? "message-file message-file-image" : "message-file";
      let preview = image ? ` data-preview-url="${url}"` : "";
      o += `<a class="${cls2}" href="${url}"${preview} target="_blank" title="${name}">${file_type_icon(ext)}<span class="message-file-name">${name}</span></a>`;
    }
    o += "</div>";
  }
  return o + "</div></div>";
}
function channels_list(channel) {
  let o = "<div class=\"sidebar-header\">Slack Archiver</div><div class=\"channel-list\">";
  let channels = db.prepare("SELECT DISTINCT channel FROM SlackArchivedData ORDER BY channel DESC").all().map(r => r.channel);
  if (channels.includes(channel)) {
    o += `<a class="channel-item active" onclick="change_channel(${h(JSON.stringify(String(channel)))})"># ${h(unsafe_str(channel))}</a>`;
  }
  for (let ch of channels) {
    if (ch !== channel) {
      o += `<a class="channel-item" onclick="change_channel(${h(JSON.stringify(String(ch)))})"># ${h(unsafe_str(ch))}</a>`;
    }
  }
  return o + "</div>";
}
function messages_list(channel) {
  let users_map = {};
  for (let r of db.prepare("SELECT DISTINCT user_id, user_name FROM SlackUsers").all()) {
    users_map[r.user_id] = r.user_name;
  }
  // Profile pictures, by user name (and by user ID).
  let icons = {};
  for (let r of db.prepare("SELECT * FROM SlackUsers").all()) {
    if (r.icon_url) {
      icons[r.user_name] = h(r.icon_url);
      icons[r.user_id] = h(r.icon_url);
    }
  }
  let rows = db.prepare("SELECT * FROM SlackArchivedData WHERE channel = ? ORDER BY date ASC, time ASC, id ASC").all(channel);
  // Group the rows into threads so that a parent and its replies stay together.
  let threads = new Map();
  for (let row of rows) {
    let key = row.thread_ts ? `thread_${row.thread_ts}` : (row.ts ? `thread_${row.ts}` : `single_${row.id}`);
    if (!threads.has(key)) threads.set(key, []);
    threads.get(key).push(row);
  }
  // Newest thread first, by the time of its first message.
  let list = Array.from(threads.values());
  let key_of = t => `${t[0].date} ${t[0].time} ${String(t[0].id).padStart(20, "0")}`;
  list.sort((a, b) => (key_of(b) < key_of(a) ? -1 : key_of(b) > key_of(a) ? 1 : 0));
  let o = "<div class=\"message-list\">";
  for (let thread_rows of list) {
    // A message with several attachments is stored as one row per file: put them back
    // together into one message (its rows share user, date and time).
    let messages = [];
    for (let row of thread_rows) {
      let key = row.ts ? `ts:${row.ts}|${row.user}` : `at:${row.user}|${row.date}|${row.time}`;
      let last = messages[messages.length - 1];
      if (!last || last.key !== key) {
        last = { key, user: row.user, date: row.date, time: row.time, text: "", files: [] };
        messages.push(last);
      }
      let text = String(row.text ?? "").trim();
      if (text !== "" && !last.text.includes(text)) {
        last.text += (last.text === "" ? "" : "\n") + text;
      }
      if (row.name) {
        last.files.push(row);
      }
    }
    messages = messages.filter(m => m.text !== "" || m.files.length > 0);
    if (messages.length == 0) continue;
    // Newest first here too: the replies stack up above the message they answer.
    let parent = messages[0];
    let replies = messages.slice(1).reverse();
    o += `<div class="thread${replies.length > 0 ? " has-replies" : ""}">`;
    replies.forEach((reply, i) => {
      o += render_message(reply, "message-item reply" + (i == replies.length - 1 ? " reply-last" : ""), icons, users_map);
    });
    o += render_message(parent, "message-item parent", icons, users_map);
    o += "</div>";
  }
  return o + "</div>";
}

function handle(req, res) {
  let channel = req.query.channel ? safe_str(req.query.channel) : null;
  if (channel === null) {
    let row = db.prepare("SELECT channel FROM SlackArchivedData ORDER BY date DESC, time DESC").get();
    channel = row ? row.channel : "";
  }
  let background_url = pick_background(req.auth);
  res.type("html").send(`<!DOCTYPE html>
<html>
  <head>
    <title>Slack Archiver</title>
    <meta charset="utf-8">
    <link rel="stylesheet" href="/slack-archiver/slack-archiver.css">
    <script type="text/javascript" src="/slack-archiver/slack-archiver.js"></script>
    <script type="text/javascript">
      function change_channel(channel_name) {
        location.href = (location.href.split("?")[0]).split("#")[0]+"?channel="+encodeURIComponent(channel_name);
      }
      function show_background(background_url) {
        document.getElementById("background").style.backgroundImage = "url(\\"" + background_url + "\\")";
      }
      window.onload = function() {
        show_background(${U.js(background_url)});
        format_messages(document);

        // Image preview tooltip setup
        const tooltip = document.createElement('div');
        tooltip.id = 'image-preview-tooltip';
        const img = document.createElement('img');
        tooltip.appendChild(img);
        document.body.appendChild(tooltip);

        document.querySelectorAll('.message-file-image').forEach(link => {
          link.addEventListener('mouseenter', function() {
            img.src = this.getAttribute('data-preview-url');
            tooltip.classList.add('visible');
          });
          link.addEventListener('mousemove', function(e) {
            const tooltipWidth = tooltip.offsetWidth || 200;
            const tooltipHeight = tooltip.offsetHeight || 200;
            let x = e.clientX + 15;
            let y = e.clientY + 15;
            if (x + tooltipWidth > window.innerWidth) x = e.clientX - tooltipWidth - 15;
            if (y + tooltipHeight > window.innerHeight) y = e.clientY - tooltipHeight - 15;
            tooltip.style.left = x + 'px';
            tooltip.style.top = y + 'px';
          });
          link.addEventListener('mouseleave', function() {
            tooltip.classList.remove('visible');
            img.src = '';
          });
        });
      }
    </script>
  </head>
  <body>
    <div id="sidebar">
      ${channels_list(channel)}
    </div>
    <div id="background">
    </div>
    <div id="body">
      ${messages_list(channel)}
    </div>
  </body>
</html>`);
}

module.exports = { handle };
