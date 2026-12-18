// Long jobs that outlive a request: saving a video or an image from a URL (YouTube and
// the other sites yt-dlp knows, or a direct link), converting an uploaded video and
// making a slideshow of the images of an upload, and reading the text of a PDF (OCR).
// They run tools/ffmpeg-video, ffmpeg-image and ffmpeg-slideshow (ffmpeg, yt-dlp and curl
// in a bubblewrap sandbox) and tools/pdf-ocr (pdftoppm and tesseract), one or a few at a
// time (config.max_jobs), the others wait.
//
// The browser polls GET /file-uploader/jobs?api=1 for the state of its user's jobs:
// the phase (fetch / download / encode / finish), how far it is, the speed and an
// estimate of the time left. The scripts tell it with "@@" lines (--events) and
// ffmpeg's -progress lines.
"use strict";
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn, execFile } = require("child_process");
const config = require("./config");
const { db, setting } = require("./db");
const U = require("./util");
const C = require("./conversions");

const TOOLS = path.join(config.root, "tools");
const VIDEO_EXTS = ["mp4", "m4v", "mov", "mkv", "webm", "avi", "wmv", "flv", "mpg", "mpeg", "ts", "m2ts", "3gp", "ogv"];
// The x265 presets offered: better pictures for the same size take longer.
const PRESETS = { quality: "slow", normal: "medium", fast: "veryfast" };
// Phases of each kind of job and their share of the progress bar.
const PHASES = {
  "url-video": [["fetch", 0.03], ["download", 0.22], ["encode", 0.72], ["finish", 0.03]],
  "url-image": [["download", 0.9], ["finish", 0.1]],
  "video": [["encode", 0.97], ["finish", 0.03]],
  "slideshow": [["encode", 0.97], ["finish", 0.03]],
  "pdf-ocr": [["render", 0.2], ["ocr", 0.78], ["finish", 0.02]],
};
// Slideshow choices: seconds per picture and the transitions.
const SLIDE_SECONDS = [2, 3, 4, 5, 7, 10];
const SLIDE_TRANSITIONS = ["random", "fade", "none"];
// OCR languages (Tesseract): the choice of the dialog -> --lang. None: pdf-ocr picks.
const OCR_LANGS = { "jpn": "jpn+eng", "eng": "eng" };
// Jobs on an uploaded file (source = its id), not on a URL.
const FILE_KINDS = ["video", "slideshow", "pdf-ocr"];
// Jobs that need ffmpeg (and its sandbox); pdf-ocr needs poppler and tesseract instead.
const FFMPEG_KINDS = ["url-video", "url-image", "video", "slideshow"];
const LOG_LINES = 80;

// Running jobs: id -> { child, state, log, canceled, dirty }
const live = new Map();

// What conversions.js needs of the uploader's settings (which files are images).
function uploader_config() {
  return { img_exts: setting("image_extensions").split(":").filter(Boolean), image_size_limit_mb: 0 };
}
function job_env() {
  let env = Object.assign({}, process.env);
  if (config.yt_dlp_dir) {
    env.PATH = `${config.yt_dlp_dir}:${env.PATH || "/usr/bin:/bin"}`;
  }
  return env;
}
// Which of the programs the jobs need are there (for the admin page and the dialog).
let tools_cache = null;
function tool_status() {
  if (tools_cache && Date.now() - tools_cache.at < 60 * 1000) {
    return tools_cache.status;
  }
  let env = job_env();
  let has = name => (env.PATH || "").split(":").some(dir => {
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch (e) {
      return false;
    }
  });
  let status = {
    ffmpeg: has("ffmpeg") && has("ffprobe"),
    yt_dlp: has("yt-dlp"),
    sandbox: has("bwrap") || process.env.FFMPEG_SANDBOX == "off",
    python3: has("python3"),
    pdftoppm: has("pdftoppm") && has("pdfinfo"),
    tesseract: has("tesseract"),
  };
  tools_cache = { at: Date.now(), status };
  return status;
}

// "90", "1:30", "01:02:03.5" -> seconds; NaN when it is not a time.
function time_seconds(text) {
  text = String(text ?? "").trim();
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(text)) {
    return NaN;
  }
  return text.split(":").reduce((sum, part) => sum * 60 + parseFloat(part), 0);
}
function fail(message, status = 400) {
  let e = new Error(message);
  e.status = status;
  throw e;
}
// The URL must be http(s) and must not point into the local network (the server would
// otherwise fetch pages of the router or of services on this machine for anyone).
function check_url(url) {
  return new Promise((resolve, reject) => {
    let child = execFile("python3", ["-I", path.join(TOOLS, "ffmpeg-urlcheck")], { timeout: 20000 }, err => {
      if (err) {
        let e = new Error("このURLは使えません（ローカルネットワークのアドレスか、名前を解決できません）。");
        e.status = 400;
        reject(e);
      } else {
        resolve();
      }
    });
    child.stdin.end(url + "\n");
  });
}
// A file name (stored HTML-escaped, as every name) from a title.
function file_name_from(title, ext, fallback) {
  let base = String(title || "").normalize("NFC").replace(/[\/\\\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  base = Array.from(base).slice(0, 80).join("").replace(/^\.+/, "").trim();
  return U.safe_str(base || fallback) + "." + ext;
}
async function new_code(tag) {
  for (;;) {
    let code = U.now_code();
    let dir = path.join(config.storage_dir, "files", tag, code);
    if (!db.prepare("SELECT id FROM SentFiles WHERE code = ?").get(code) && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      return code;
    }
    await U.sleep(1000);
  }
}
function parse_json(text, fallback = {}) {
  try {
    return JSON.parse(text || "");
  } catch (e) {
    return fallback;
  }
}

// ---- the state shown to the browser ----
function phase_list(kind) {
  return (PHASES[kind] || []).map(([id, weight]) => ({ id, weight }));
}
// Overall progress (0..1) from the phase and how far it is.
function overall(kind, state) {
  let total = 0;
  for (let [id, weight] of PHASES[kind] || []) {
    if (id == state.phase) {
      return Math.min(1, total + weight * (state.phase_progress || 0));
    }
    total += weight;
  }
  return state.phase == "done" ? 1 : 0;
}
function view(row) {
  let entry = live.get(row.id);
  let state = entry ? entry.state : parse_json(row.state);
  let options = parse_json(row.options);
  let out = {
    id: row.id,
    kind: row.kind,
    status: row.status,
    source: FILE_KINDS.includes(row.kind) ? options.name || "" : row.source,
    title: state.title || options.name || "",
    phases: phase_list(row.kind),
    state,
    progress: row.status == "done" ? 1 : overall(row.kind, state),
    message: row.message || "",
    log: row.status == "failed" ? String(row.log || "").split("\n").slice(-30).join("\n") : "",
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    elapsed: row.started_at ? Math.max(0, Math.round(((row.finished_at ? Date.parse(row.finished_at.replace(" ", "T")) : Date.now()) - Date.parse(row.started_at.replace(" ", "T"))) / 1000)) : 0,
    result: null,
    position: 0,
  };
  if (row.status == "queued") {
    out.position = db.prepare("SELECT COUNT(*) n FROM Jobs WHERE status = 'queued' AND id <= ?").get(row.id).n
      + db.prepare("SELECT COUNT(*) n FROM Jobs WHERE status = 'running'").get().n;
  }
  if (row.result_file_id) {
    let f = db.prepare("SELECT id, name, path, tag FROM SentFiles WHERE id = ?").get(row.result_file_id);
    if (f) {
      out.result = { id: f.id, name: U.unsafe_str(f.name), url: U.file_url(f.path), tag: U.unsafe_str(f.tag) };
    }
  }
  return out;
}

// ---- running ----
function save_state(id, entry) {
  db.prepare("UPDATE Jobs SET state = ?, log = ? WHERE id = ?").run(JSON.stringify(entry.state), entry.log.join("\n"), id);
  entry.dirty = false;
}
function add_log(entry, line) {
  entry.log.push(line.length > 500 ? line.slice(0, 500) + "…" : line);
  if (entry.log.length > LOG_LINES) {
    entry.log.splice(0, entry.log.length - LOG_LINES);
  }
}
// Reads one line of the script's stdout.
function on_line(row, entry, line) {
  let s = entry.state;
  let m;
  entry.dirty = true;
  if ((m = line.match(/^@@phase (\w+)/))) {
    // yt-dlp first looks the video up ("fetch"); the download starts with its first
    // progress line.
    s.phase = m[1] == "download" && row.kind == "url-video" ? "fetch" : m[1];
    s.phase_progress = 0;
    s.eta = null;
    s.speed = null;
  } else if ((m = line.match(/^@@progress (\d+) (\d+)/))) {
    // pdf-ocr: pages done of all, in this phase. The time left is guessed from the
    // time the pages so far took.
    let done = parseInt(m[1], 10);
    let total = parseInt(m[2], 10);
    if (done == 0 || !s.phase_started) {
      s.phase_started = Date.now();
    }
    s.page = done;
    s.pages = total;
    s.phase_progress = total > 0 ? Math.min(1, done / total) : 0;
    s.eta = done > 0 ? ((Date.now() - s.phase_started) / 1000) * (total - done) / done : null;
  } else if ((m = line.match(/^@@duration ([\d.]+)/))) {
    let d = parseFloat(m[1]);
    if (d > 0) {
      s.duration = d;
    }
  } else if ((m = line.match(/^@@title (.*)/))) {
    s.title = m[1].slice(0, 200);
  } else if ((m = line.match(/^@@dl (\S+) (\S+) (\S+) (\S+)/))) {
    let num = v => (/^[\d.]+$/.test(v) ? parseFloat(v) : null);
    let dl = s.dl || (s.dl = { part: 1, parts: entry.parts || 1, finished: 0, done: 0, total: 0 });
    dl.parts = Math.max(dl.parts, entry.parts || 1);
    dl.done = num(m[1]) || 0;
    dl.total = num(m[2]) || dl.total;
    dl.speed = num(m[3]);
    s.phase = "download";
    s.speed = null;
    s.eta = num(m[4]);
    // Parts after this one are not known yet: count them as big as this one, at most.
    let all = dl.finished + (dl.total || dl.done) * (dl.parts - dl.part + 1);
    let frac = all > 0 ? (dl.finished + dl.done) / all : 0;
    s.phase_progress = Math.max(s.phase_progress || 0, Math.min(1, frac));
  } else if ((m = line.match(/^\[info\] .*Downloading \d+ format\(s\): (\S+)/))) {
    entry.parts = m[1].split("+").length;
    add_log(entry, line);
  } else if (/^\[download\] Destination: /.test(line)) {
    if (s.dl && s.dl.done > 0) {
      s.dl.finished += s.dl.total || s.dl.done;
      s.dl.part++;
      s.dl.done = 0;
      s.dl.total = 0;
    }
    add_log(entry, line.replace(/\/[^ ]*\//, ""));
  } else if ((m = line.match(/^out_time_us=(\d+)/))) {
    s.out_time = parseInt(m[1], 10) / 1e6;
    let length = encode_length(row, s);
    if (length > 0) {
      s.length = length;
      s.phase_progress = Math.min(1, s.out_time / length);
      if (s.speed > 0) {
        s.eta = Math.max(0, (length - s.out_time) / s.speed);
      }
    }
  } else if ((m = line.match(/^speed=\s*([\d.]+)x/))) {
    s.speed = parseFloat(m[1]);
  } else if ((m = line.match(/^total_size=(\d+)/))) {
    s.size = parseInt(m[1], 10);
  } else if (/^(frame|fps|stream_\d|bitrate|out_time|dup_frames|drop_frames|progress|total_size|speed)=?/.test(line)) {
    // the other -progress lines
  } else if (line.trim() !== "") {
    add_log(entry, line);
  }
}
// Seconds of picture the encoding makes (the length cut by --start / --end).
function encode_length(row, s) {
  let o = parse_json(row.options);
  let start = time_seconds(o.start);
  let end = time_seconds(o.end);
  let length = isFinite(end) ? end : s.duration || 0;
  if (isFinite(start)) {
    length -= start;
  }
  return length;
}

function remove_leftovers(dir, id) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    return;
  }
  for (let name of entries) {
    if (name.startsWith(`.job-${id}.`) || name == `.job-${id}` || name.startsWith(".ffmpeg-work.")) {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }
}
function remove_if_empty(dir) {
  try {
    if (fs.readdirSync(dir).length == 0) {
      fs.rmdirSync(dir);
    }
  } catch (e) {}
}

// What to run for a job: { cwd, args, dir (where the output goes), out (temporary
// output, relative to dir) }.
async function prepare(row) {
  let o = parse_json(row.options);
  let preset = PRESETS[o.quality] || PRESETS.normal;
  let cut = [];
  if (o.start) cut.push("--start", o.start);
  if (o.end) cut.push("--end", o.end);
  if (row.kind == "url-video" || row.kind == "url-image") {
    let code = o.code || (o.code = await new_code(row.tag));
    db.prepare("UPDATE Jobs SET options = ? WHERE id = ?").run(JSON.stringify(o), row.id);
    let dst_dir = `files/${row.tag}/${code}`;
    let dir = C.abs_storage(dst_dir);
    fs.mkdirSync(dir, { recursive: true });
    if (row.kind == "url-video") {
      let out = `.job-${row.id}.mp4`;
      return {
        cwd: dir, dir, dst_dir, code, out,
        args: [path.join(TOOLS, "ffmpeg-video"), "--input-file", row.source, "--yt-dlp-download", "--events",
          "--preset", preset, ...cut, "--output-file", path.join(dir, out)],
      };
    }
    // ffmpeg-image writes a random name into its working directory.
    let work = path.join(dir, `.job-${row.id}`);
    fs.mkdirSync(work, { recursive: true });
    return { cwd: work, dir, dst_dir, code, out: null, work, args: [path.join(TOOLS, "ffmpeg-image"), "--input-file", row.source] };
  }
  // "video": an uploaded file, converted next to it; "slideshow": the images of its
  // upload (and its music), made into slideshow.mp4 of the upload.
  let data = db.prepare("SELECT * FROM SentFiles WHERE id = ?").get(parseInt(row.source, 10));
  if (!data || !C.is_file(C.abs_storage(data.path))) {
    fail("The source file is missing.");
  }
  let dst_dir = C.upload_root_of(data);
  let dir = C.abs_storage(dst_dir);
  if (row.kind == "pdf-ocr") {
    // The pages and the text are made in a work folder and moved next to the PDF.
    let work = path.join(dir, `.job-${row.id}`);
    fs.mkdirSync(work, { recursive: true });
    let args = [path.join(TOOLS, "pdf-ocr"), "--events", "--input-file", C.abs_storage(data.path), "--output-dir", work];
    if (o.lang) args.push("--lang", o.lang);
    return { cwd: work, dir, dst_dir, code: data.code, out: null, work, data, args };
  }
  let out = `.job-${row.id}.mp4`;
  if (row.kind == "slideshow") {
    let { images, audio } = C.slideshow_sources(uploader_config(), data);
    images = images.filter(d => C.is_file(C.abs_storage(d.path)));
    if (images.length == 0) {
      fail("The images are missing.");
    }
    let args = [path.join(TOOLS, "ffmpeg-slideshow"), "--events", "--preset", "medium",
      "--duration", String(o.seconds), "--transition", o.transition];
    for (let d of images.slice(0, C.SLIDESHOW_MAX)) {
      args.push("--input-file", C.abs_storage(d.path));
    }
    if (audio && C.is_file(C.abs_storage(audio.path))) {
      args.push("--audio", C.abs_storage(audio.path));
    }
    args.push("--output-file", path.join(dir, out));
    return { cwd: dir, dir, dst_dir, code: data.code, out, data, args };
  }
  return {
    cwd: dir, dir, dst_dir, code: data.code, out, data,
    args: [path.join(TOOLS, "ffmpeg-video"), "--input-file", C.abs_storage(data.path), "--events",
      "--preset", preset, ...cut, "--output-file", path.join(dir, out)],
  };
}

async function start(row) {
  let entry = { child: null, state: { phase: PHASES[row.kind][0][0], phase_progress: 0 }, log: [], canceled: false, dirty: true };
  live.set(row.id, entry);
  db.prepare("UPDATE Jobs SET status = 'running', started_at = datetime('now', 'localtime') WHERE id = ?").run(row.id);
  let plan;
  try {
    plan = await prepare(row);
  } catch (e) {
    return finish(row, entry, null, e.message);
  }
  entry.plan = plan;
  if (row.kind == "url-image") {
    entry.state.phase = "download";
  }
  let child = spawn("nice", ["-n", "10", "bash", ...plan.args], {
    cwd: plan.cwd, env: job_env(), detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  entry.child = child;
  readline.createInterface({ input: child.stdout }).on("line", line => on_line(row, entry, line));
  readline.createInterface({ input: child.stderr }).on("line", line => {
    if (line.trim() !== "") add_log(entry, line);
    entry.dirty = true;
  });
  child.on("error", e => add_log(entry, `Could not start: ${e.message}`));
  child.on("close", (code, signal) => {
    finish(row, entry, code, null).catch(e => console.error(new Date().toISOString(), "[jobs]", e));
  });
}

// The last lines that say what went wrong.
function error_of(entry) {
  let lines = entry.log.filter(l => !/^(WARNING|\[download\]|\[info\]|\[youtube\]|ffmpeg-sandbox --|yt-dlp --|  \()/.test(l) && l.trim());
  return lines.slice(-3).join(" / ").slice(0, 400) || "The job failed.";
}

async function finish(row, entry, code, error) {
  let plan = entry.plan;
  let status = "failed";
  let message = error;
  let result_id = null;
  try {
    if (entry.canceled) {
      status = "canceled";
      message = "キャンセルしました。";
    } else if (!error && code === 0 && plan) {
      entry.state.phase = "finish";
      entry.state.phase_progress = 0;
      result_id = await U.with_lock("dir:" + plan.dst_dir, () => publish(row, entry, plan));
      status = "done";
      message = null;
    } else if (!error) {
      message = error_of(entry);
    }
  } catch (e) {
    status = "failed";
    message = e.message;
  }
  if (plan) {
    remove_leftovers(plan.dir, row.id);
    if ((row.kind == "url-video" || row.kind == "url-image") && status != "done") {
      remove_if_empty(plan.dir);
    }
  }
  entry.state.phase = status == "done" ? "done" : entry.state.phase;
  entry.state.phase_progress = status == "done" ? 1 : entry.state.phase_progress;
  entry.state.eta = null;
  db.prepare(`UPDATE Jobs SET status = ?, message = ?, result_file_id = ?, state = ?, log = ?,
      finished_at = datetime('now', 'localtime') WHERE id = ?`)
    .run(status, message, result_id, JSON.stringify(entry.state), entry.log.join("\n"), row.id);
  live.delete(row.id);
  pump();
}

// Moves the output into place and records it; returns the SentFiles id.
async function publish(row, entry, plan) {
  let s = entry.state;
  if (row.kind == "url-video") {
    let name = file_name_from(s.title, "mp4", `video_${plan.code}`);
    fs.renameSync(path.join(plan.dir, plan.out), path.join(plan.dir, name));
    C.register_output(plan.dir, plan.dst_dir, name, plan.code, row.tag);
    return db.prepare("SELECT id FROM SentFiles WHERE name = ? AND code = ? AND tag = ?").get(name, plan.code, row.tag).id;
  }
  if (row.kind == "url-image") {
    let made = fs.readdirSync(plan.work).filter(n => /\.(jpg|png)$/.test(n) && fs.lstatSync(path.join(plan.work, n)).isFile());
    if (made.length == 0) {
      fail("No image was made.");
    }
    let ext = U.ext_of(made[0]);
    let stem = "";
    try {
      stem = decodeURIComponent(new URL(row.source).pathname.split("/").pop().replace(/\.[^.]*$/, ""));
    } catch (e) {}
    let name = file_name_from(stem, ext, `image_${plan.code}`);
    fs.renameSync(path.join(plan.work, made[0]), path.join(plan.dir, name));
    C.register_output(plan.dir, plan.dst_dir, name, plan.code, row.tag);
    return db.prepare("SELECT id FROM SentFiles WHERE name = ? AND code = ? AND tag = ?").get(name, plan.code, row.tag).id;
  }
  if (row.kind == "pdf-ocr") {
    // <name>-001.jpg, ... (as "PDF → JPG") and <name>.ocr.txt next to the PDF.
    let src = plan.data.name;
    let folder = U.dirname_of(src) == "." ? "" : U.dirname_of(src) + "/";
    let stem = folder + U.stem_of(src);
    let pages = fs.readdirSync(plan.work).filter(n => /^page-\d+\.jpg$/.test(n)).sort();
    if (pages.length == 0 || !C.is_file(path.join(plan.work, "text.txt"))) {
      fail("No page was read.");
    }
    fs.mkdirSync(path.join(plan.dir, folder || "."), { recursive: true });
    let move = (from, name) => {
      fs.renameSync(path.join(plan.work, from), path.join(plan.dir, name));
      C.register_output(plan.dir, plan.dst_dir, name, plan.code, plan.data.tag);
    };
    for (let n of pages) {
      move(n, `${stem}-${n.slice(5)}`);
    }
    let text = `${stem}.ocr.txt`;
    move("text.txt", text);
    s.size = fs.statSync(path.join(plan.dir, text)).size;
    return db.prepare("SELECT id FROM SentFiles WHERE name = ? AND code = ? AND tag = ?").get(text, plan.code, plan.data.tag).id;
  }
  // video: <name>.h265.mp4 next to the source; slideshow: slideshow.mp4 of the upload
  // (each replacing an earlier one).
  let name = "slideshow.mp4";
  if (row.kind == "video") {
    let src = plan.data.name;
    let folder = U.dirname_of(src) == "." ? "" : U.dirname_of(src) + "/";
    name = `${folder}${U.stem_of(src)}.h265.mp4`;
  }
  fs.renameSync(path.join(plan.dir, plan.out), path.join(plan.dir, name));
  C.register_output(plan.dir, plan.dst_dir, name, plan.code, plan.data.tag);
  return db.prepare("SELECT id FROM SentFiles WHERE name = ? AND code = ? AND tag = ?").get(name, plan.code, plan.data.tag).id;
}

// Starts waiting jobs while fewer than max_jobs run.
function pump() {
  let running = db.prepare("SELECT COUNT(*) n FROM Jobs WHERE status = 'running'").get().n;
  let slots = Math.max(1, config.max_jobs || 1) - running;
  if (slots <= 0) {
    return;
  }
  for (let row of db.prepare("SELECT * FROM Jobs WHERE status = 'queued' ORDER BY id LIMIT ?").all(slots)) {
    start(row).catch(e => console.error(new Date().toISOString(), "[jobs]", e));
  }
}
// Progress is written to the database every few seconds (for the admin page and in
// case the server stops).
setInterval(() => {
  for (let [id, entry] of live) {
    if (entry.dirty) save_state(id, entry);
  }
}, 3000).unref();

// At start: jobs that were running when the server stopped are lost.
function recover() {
  db.prepare(`UPDATE Jobs SET status = 'failed', message = 'サーバの再起動で中断されました。もう一度お試しください。',
      finished_at = datetime('now', 'localtime') WHERE status = 'running'`).run();
  pump();
}
// When the server stops, its jobs stop too (they run in their own process groups).
function stop_all() {
  for (let entry of live.values()) {
    if (entry.child && entry.child.pid) {
      try {
        process.kill(-entry.child.pid, "SIGTERM");
      } catch (e) {}
    }
  }
}
process.on("exit", stop_all);

// ---- requests ----
function need_user(req) {
  let a = req.auth;
  if (!a.user) {
    fail("名前を設定（またはログイン）してから使ってください。", 403);
  }
  return a;
}
function job_of(req) {
  let a = need_user(req);
  let row = db.prepare("SELECT * FROM Jobs WHERE id = ?").get(parseInt(req.params.id, 10) || 0);
  if (!row || (row.user_id != a.user_id && !a.admin)) {
    fail("The job is not found.", 404);
  }
  return row;
}
function send_error(res, e) {
  if (e.status && e.status < 500) {
    return res.status(e.status).json({ error: e.message });
  }
  console.error(new Date().toISOString(), "[jobs]", e);
  res.status(500).json({ error: e.message });
}

// GET: this user's jobs (the unfinished ones and the recent finished ones not dismissed).
function list(req, res) {
  res.set("Cache-Control", "no-store");
  let a = req.auth;
  if (!a.user) {
    return res.json({ jobs: [], tools: tool_status(), video_exts: VIDEO_EXTS });
  }
  let rows = db.prepare(`SELECT * FROM Jobs WHERE user_id = ? AND (status IN ('queued', 'running') OR dismissed = 0)
      ORDER BY id DESC LIMIT 20`).all(a.user_id);
  res.json({ jobs: rows.map(view), tools: tool_status(), video_exts: VIDEO_EXTS });
}

// POST kind=url-video|url-image url=... | kind=video file=<id>; quality, start, end.
async function create(req, res) {
  try {
    let a = need_user(req);
    let b = req.body || {};
    let kind = String(b.kind || "");
    if (!PHASES[kind]) {
      fail("Unknown kind of job.");
    }
    let t = tool_status();
    if (kind == "pdf-ocr" && (!t.pdftoppm || !t.tesseract)) {
      fail("このサーバには文字認識に必要なプログラム（poppler-utils, tesseract-ocr）がありません。管理者に連絡してください。", 503);
    }
    if (FFMPEG_KINDS.includes(kind) && (!t.ffmpeg || !t.sandbox || !t.python3 || (kind == "url-video" && !t.yt_dlp))) {
      fail("このサーバには必要なプログラム（ffmpeg, bwrap, python3" + (kind == "url-video" ? ", yt-dlp" : "") + "）がありません。管理者に連絡してください。", 503);
    }
    let waiting = db.prepare("SELECT COUNT(*) n FROM Jobs WHERE user_id = ? AND status IN ('queued', 'running')").get(a.user_id).n;
    if (waiting >= (config.max_jobs_per_user || 5)) {
      fail(`処理中・待機中のジョブが多すぎます（${waiting} 件）。終わるのを待ってください。`, 429);
    }
    let options = { quality: PRESETS[b.quality] ? String(b.quality) : "normal" };
    for (let k of ["start", "end"]) {
      let v = String(b[k] || "").trim();
      if (v !== "") {
        if (!isFinite(time_seconds(v))) fail(`${k == "start" ? "開始" : "終了"}時刻は 90、1:30、1:02:03 のように入力してください。`);
        options[k] = v;
      }
    }
    if (options.start && options.end && time_seconds(options.end) <= time_seconds(options.start)) {
      fail("終了時刻は開始時刻より後にしてください。");
    }
    let source;
    let tag = a.user_name;
    if (kind == "video") {
      let data = db.prepare("SELECT * FROM SentFiles WHERE id = ? AND stt = 1").get(parseInt(b.file, 10) || 0);
      if (!data || !VIDEO_EXTS.includes(U.ext_of(data.name))) {
        fail("The video is not found.", 404);
      }
      source = String(data.id);
      tag = data.tag;
      options.name = U.unsafe_str(data.name);
    } else if (kind == "pdf-ocr") {
      let data = db.prepare("SELECT * FROM SentFiles WHERE id = ? AND stt = 1").get(parseInt(b.file, 10) || 0);
      if (!data || U.ext_of(data.name) != "pdf") {
        fail("The PDF is not found.", 404);
      }
      delete options.quality;
      if (Object.hasOwn(OCR_LANGS, String(b.lang))) options.lang = OCR_LANGS[String(b.lang)];
      source = String(data.id);
      tag = data.tag;
      options.name = U.unsafe_str(data.name);
    } else if (kind == "slideshow") {
      let data = db.prepare("SELECT * FROM SentFiles WHERE id = ? AND stt = 1").get(parseInt(b.file, 10) || 0);
      let images = data ? C.slideshow_sources(uploader_config(), data).images : [];
      if (!data || !images.some(d => d.id == data.id)) {
        fail("The image is not found.", 404);
      }
      if (images.length < 2) {
        fail("スライドショーには 2 枚以上の画像が必要です。");
      }
      if (images.length > C.SLIDESHOW_MAX) {
        fail(`スライドショーにできるのは ${C.SLIDESHOW_MAX} 枚までです（${images.length} 枚あります）。`);
      }
      let seconds = parseInt(b.seconds, 10);
      options.seconds = SLIDE_SECONDS.includes(seconds) ? seconds : 4;
      options.transition = SLIDE_TRANSITIONS.includes(String(b.transition)) ? String(b.transition) : "random";
      delete options.quality;
      delete options.start;
      delete options.end;
      source = String(data.id);
      tag = data.tag;
      options.name = `${images.length} 枚の画像`;
    } else {
      let url = String(b.url || "").trim();
      let parsed;
      try {
        parsed = new URL(url);
      } catch (e) {
        fail("URL を正しく入力してください。");
      }
      if (!/^https?:$/.test(parsed.protocol) || url.length > 2000 || parsed.username || parsed.password) {
        fail("http:// か https:// で始まる URL を入力してください。");
      }
      await check_url(parsed.href);
      source = parsed.href;
    }
    let r = db.prepare("INSERT INTO Jobs (user_id, tag, kind, source, options) VALUES (?, ?, ?, ?, ?)")
      .run(a.user_id, tag, kind, source, JSON.stringify(options));
    pump();
    res.json({ job: view(db.prepare("SELECT * FROM Jobs WHERE id = ?").get(r.lastInsertRowid)) });
  } catch (e) {
    send_error(res, e);
  }
}

function cancel(req, res) {
  try {
    let row = job_of(req);
    if (row.status == "queued") {
      db.prepare("UPDATE Jobs SET status = 'canceled', message = 'キャンセルしました。', finished_at = datetime('now', 'localtime') WHERE id = ?").run(row.id);
    } else if (row.status == "running") {
      let entry = live.get(row.id);
      if (entry) {
        entry.canceled = true;
        if (entry.child && entry.child.pid) {
          // The script removes its work files on TERM; KILL if it does not end.
          try {
            process.kill(-entry.child.pid, "SIGTERM");
          } catch (e) {}
          setTimeout(() => {
            if (live.get(row.id) === entry) {
              try {
                process.kill(-entry.child.pid, "SIGKILL");
              } catch (e) {}
            }
          }, 10000).unref();
        }
      }
    }
    res.json({ job: view(db.prepare("SELECT * FROM Jobs WHERE id = ?").get(row.id)) });
  } catch (e) {
    send_error(res, e);
  }
}
function dismiss(req, res) {
  try {
    let row = job_of(req);
    if (row.status == "queued" || row.status == "running") {
      fail("Cancel the job first.");
    }
    db.prepare("UPDATE Jobs SET dismissed = 1 WHERE id = ?").run(row.id);
    res.json({ ok: true });
  } catch (e) {
    send_error(res, e);
  }
}

// For the admin page.
function recent_jobs(limit = 20) {
  return db.prepare(`SELECT j.*, u.name AS user_name FROM Jobs j LEFT JOIN Users u ON u.id = j.user_id
      ORDER BY j.id DESC LIMIT ?`).all(limit).map(row => Object.assign(view(row), { user_name: row.user_name }));
}

module.exports = { VIDEO_EXTS, PRESETS, tool_status, list, create, cancel, dismiss, recover, recent_jobs, stop_all, time_seconds };
