// Backend of the LaTeX editor (port of latex-editor/latex-editor.php). Files live in
// <storage>/files/<tag>/<code>/, where <tag> is the tag of the upload code.
//
//   GET  /latex-editor/?code=&top_level=&api=state            -> JSON project state
//   POST /latex-editor/?code=&top_level=&api=save  file_name, file_data, rev
//                                               -> writes the file, compiles, JSON state
//   POST /latex-editor/?code=&top_level=&api=store file_name, file_data, rev
//                                               -> writes the file only (sendBeacon on leave)
//   POST /latex-editor/?code=&top_level=&api=compile          -> compiles, JSON state
//   save/compile also take engine (one of TEX_ENGINES), remembered for the project.
"use strict";
const fs = require("fs");
const path = require("path");
const { db, setting } = require("./db");
const U = require("./util");
const C = require("./conversions");
const { is_removable_file } = require("./uploader");
const { h, safe_str, unsafe_str } = U;

function editor_file_kind(name, img_exts) {
  let ext = U.ext_of(name);
  if (img_exts.includes(ext)) return "image";
  if (["pdf", "zip", "dvi", "gz", "docx", "xlsx", "pptx"].includes(ext)) return "binary";
  return "text";
}
// "thesis/" for top_level "thesis/main.tex", "" for a main file at the top.
function top_level_folder(top_level) {
  let pos = top_level.lastIndexOf("/");
  return pos < 0 ? "" : top_level.slice(0, pos + 1);
}
// Per-project settings, stored next to the files so they work from any browser.
function editor_settings(p, update = null) {
  let file = path.join(p.disk, ".editor-settings.json");
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch (e) {}
  if (update) {
    settings.engines = Object.assign({}, settings.engines || {}, update.engines || {});
    if (C.is_dir(p.disk)) {
      fs.writeFileSync(file, JSON.stringify(settings));
    }
  }
  return settings;
}
// Engine of the main file: chosen in the editor, else its magic comment, else the default.
function editor_engine(p) {
  let s = editor_settings(p);
  if (s.engines && C.TEX_ENGINES[s.engines[p.top_level]]) {
    return s.engines[p.top_level];
  }
  return C.tex_engine_of(path.join(p.disk, p.top_level));
}
function editor_state(p, extra = {}) {
  let base_url = U.file_url(p.dir_name);
  // The main file may be in a folder ("thesis/main.tex"); its outputs are next to it.
  let folder = top_level_folder(p.top_level);
  let stem = folder + U.stem_of(p.top_level);
  let out_name = `${stem}.out.txt`;
  let pdf_name = `${stem}.pdf`;
  let files = [];
  let seen = new Set();
  let enc = name => name.split("/").map(encodeURIComponent).join("/");
  for (let data of db.prepare("SELECT * FROM SentFiles WHERE code = ? AND tag = ? AND stt = 1 ORDER BY name ASC").all(p.code, p.tag)) {
    if (seen.has(data.name) || data.name == out_name) continue;
    seen.add(data.name);
    files.push({ name: unsafe_str(data.name), kind: editor_file_kind(data.name, p.img_exts), url: `${base_url}/${enc(data.name)}` });
  }
  let pdf = null;
  let pdf_disk = path.join(p.disk, pdf_name);
  if (C.is_file(pdf_disk)) {
    pdf = { url: `${base_url}/${enc(pdf_name)}`, mtime: C.mtime(pdf_disk) };
  }
  let log = null;
  let out_disk = path.join(p.disk, out_name);
  if (C.is_file(out_disk)) {
    let buf = fs.readFileSync(out_disk);
    log = { url: `${base_url}/${enc(out_name)}`, text: buf.slice(Math.max(0, buf.length - 400000)).toString("utf8") };
  }
  return Object.assign({
    code: p.code,
    tag: p.tag,
    top_level: unsafe_str(p.top_level),
    writable: p.writable,
    files,
    engine: editor_engine(p),
    pdf,
    log,
  }, extra);
}
// Write one source file. Each save carries the time of the edit (rev, in ms); a save
// older than the one already on disk is ignored, so a request that arrives late cannot
// put older text back.
async function editor_write(p, file_name, file_data, rev) {
  fs.mkdirSync(p.disk, { recursive: true });
  let written = await U.with_lock("write:" + p.disk, () => {
    let revs_path = path.join(p.disk, ".editor-revs.json");
    let revs = {};
    try {
      revs = JSON.parse(fs.readFileSync(revs_path, "utf8")) || {};
    } catch (e) {}
    if (rev <= 0 || !(file_name in revs) || rev >= revs[file_name]) {
      let dest = path.join(p.disk, file_name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file_data);
      if (rev > 0) {
        revs[file_name] = rev;
        fs.writeFileSync(revs_path, JSON.stringify(revs));
      }
      return true;
    }
    return false;
  });
  let row = db.prepare("SELECT id FROM SentFiles WHERE code = ? AND tag = ? AND name = ?").get(p.code, p.tag, file_name);
  if (row) {
    db.prepare("UPDATE SentFiles SET stt = 1, hidden_at = NULL WHERE id = ?").run(row.id);
    if (written) {
      db.prepare("UPDATE SentFiles SET updated_at = ? WHERE id = ?").run(U.time_stamp(), row.id);
    }
  } else {
    db.prepare("INSERT INTO SentFiles (name, path, code, tag, stt, updated_at) VALUES (?, ?, ?, ?, 1, ?)").run(file_name, `${p.dir_name}/${file_name}`, p.code, p.tag, U.time_stamp());
  }
  return written;
}
// One compile at a time per project: two TeX runs in the same directory would
// overwrite each other's .aux/.pdf.
function editor_compile(p) {
  return U.with_lock("dir:" + p.dir_name, async () => {
    // TeX runs in the folder of the main file.
    let folder = top_level_folder(p.top_level);
    let cwd = folder === "" ? p.disk : path.join(p.disk, folder);
    let main = p.top_level.slice(folder.length);
    // Images uploaded next to the main file are referenced as <img_dir>/<name>; link
    // them there during the compile. Only when there is no such folder already: a
    // project uploaded as a folder has its real <img_dir>, which must not be touched.
    let img_dir = path.join(cwd, p.img_dir);
    let linked = !fs.existsSync(img_dir);
    if (!linked) {
      try {
        let st = fs.lstatSync(img_dir);
        if (st.isDirectory()) {
          // Left over from an interrupted compile: nothing but links. Rebuild it.
          linked = fs.readdirSync(img_dir).every(e => fs.lstatSync(path.join(img_dir, e)).isSymbolicLink());
          if (linked) {
            fs.rmSync(img_dir, { recursive: true, force: true });
          }
        }
      } catch (e) {}
    }
    if (linked) {
      fs.mkdirSync(img_dir, { recursive: true });
      for (let entry of fs.readdirSync(cwd)) {
        if (p.img_exts.some(ext => entry.endsWith("." + ext)) && C.is_file(path.join(cwd, entry))) {
          try {
            fs.symlinkSync(path.join("..", entry), path.join(img_dir, entry));
          } catch (e) {}
        }
      }
    }
    let started = Math.floor(Date.now() / 1000);
    let result = await C.tex_compile({
      cwd, dst_dir: p.dir_name + (folder === "" ? "" : "/" + folder.replace(/\/$/, "")),
      src: main, code: p.code, tag: p.tag, name_prefix: folder, engine: editor_engine(p),
    });
    if (linked) {
      fs.rmSync(img_dir, { recursive: true, force: true });
    }
    let pdf = path.join(cwd, U.stem_of(main) + ".pdf");
    let pdf_made = C.is_file(pdf) && C.mtime(pdf) >= started - 1;
    return { compiled: true, error: result != 0 || !pdf_made, pdf_updated: pdf_made };
  });
}

function json_out(res, data) {
  res.set("Cache-Control", "no-store");
  res.json(data);
}

async function handle(req, res) {
  let qs = req.originalUrl.split("?")[1] || "";
  let query = Object.fromEntries(new URLSearchParams(qs));
  let a = req.auth;
  let code = query.code ? safe_str(query.code) : "";
  if (!U.is_code(code)) {
    return res.redirect(302, "/");
  }
  let row = db.prepare("SELECT tag FROM SentFiles WHERE code = ?").get(code);
  let tag = row ? row.tag : a.user_name;
  let top_level = query.top_level ? U.safe_rel_path(query.top_level) : "";
  if (top_level === "") {
    return res.redirect(302, "/");
  }
  let img_dir = query.img_dir ? safe_str(query.img_dir).replace(/\/|\\|\.\./g, "") : "fig";
  if (img_dir === "" || img_dir === ".") img_dir = "fig";
  let dir_name = `files/${tag}/${code}`;
  let c = { auth: a, user_name: a.user_name, admin: a.admin };
  let p = {
    code, tag, top_level, img_dir, dir_name,
    disk: C.abs_storage(dir_name),
    img_exts: setting("image_extensions").split(":").filter(Boolean),
    writable: is_removable_file(c, tag),
  };

  let api = query.api || "";
  if (api == "state") {
    return json_out(res, editor_state(p));
  }
  if (api == "save" || api == "compile" || api == "store") {
    if (req.method != "POST") {
      return res.status(405).end();
    }
    if (!p.writable) {
      return json_out(res, editor_state(p, { compiled: false, error: true, message: "This project belongs to another user; it is read-only." }));
    }
    let body = req.body || {};
    let written = null;
    if (api != "compile" && body.file_name) {
      // May be inside a folder of the project ("chapters/intro.tex").
      let file_name = U.safe_rel_path(body.file_name);
      if (file_name === "" || file_name[0] == "." || file_name.includes("/.")) {
        return json_out(res, { error: true, message: "Invalid file name." });
      }
      let file_data = String(body.file_data ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      written = await editor_write(p, file_name, file_data, parseInt(body.rev, 10) || 0);
    }
    if (api != "store" && C.TEX_ENGINES[body.engine] && body.engine !== editor_engine(p)) {
      editor_settings(p, { engines: { [top_level]: body.engine } });
    }
    if (api == "store") {
      // Save only (sent with navigator.sendBeacon when leaving the page): no compile.
      return json_out(res, { saved: true, written });
    }
    // Finishes even if the browser goes away (the compile is not tied to the request).
    let result = await editor_compile(p);
    return json_out(res, editor_state(p, Object.assign(result, { written })));
  }

  let js_init = "";
  js_init += `editor.code = ${U.js(code)};`;
  js_init += `editor.tag = ${U.js(tag)};`;
  js_init += `editor.top_level = ${U.js(unsafe_str(top_level))};`;
  js_init += `editor.img_dir = ${U.js(img_dir)};`;
  let options = Object.entries(C.TEX_ENGINES).map(([id, label]) => `<option value="${id}">${label}</option>`).join("");
  res.set("Cache-Control", "no-store");
  res.type("html").send(`<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${top_level} - LaTeX Editor</title>
    <link rel="icon" href="/favicon.ico">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.css">
    <link rel="stylesheet" href="/latex-editor/latex-editor.css">
    <script src="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.js"></script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/mode/stex/stex.min.js"></script>
    <script type="text/javascript" src="/latex-editor/latex-editor.js"></script>
    <script type="text/javascript">
      ${js_init}
    </script>
    <script type="module" src="/latex-editor/pdf-pane.mjs"></script>
  </head>
  <body>
    <header id="top-bar">
      <a class="brand" href="/file-uploader/?tag=${h(encodeURIComponent(unsafe_str(tag)))}" title="Back to the file uploader">
        <img src="/file-uploader/logo.png" alt="File uploader">
      </a>
      <div class="project">
        <span class="project-file" id="project-file"></span>
        <span class="project-meta">${tag} / ${code}</span>
      </div>
      <div class="toolbar">
        <button type="button" id="compile" class="btn btn-primary" title="Save and compile (Ctrl+S)">
          <span class="status-dot"></span><span id="compile-label">Compile</span>
        </button>
        <select id="engine" class="engine" title="TeX engine (also set by a &quot;% !TEX program = lualatex&quot; line in the main file)">
          ${options}
        </select>
        <label class="switch" title="Save and compile 2 seconds after you stop typing. Off: only save.">
          <input type="checkbox" id="auto-compile"><span>Auto</span>
        </label>
        <span id="status" class="status"></span>
        <iframe id="uploader" title="Upload files to this project" src="/file-uploader/?code=${encodeURIComponent(code)}&amp;embed&amp;reload=0"></iframe>
      </div>
    </header>
    <main id="workspace">
      <nav id="file-pane" aria-label="Project files">
        <div class="pane-head">
          <span>Files</span>
          <button type="button" class="icon-btn" id="new-file" title="New file">+</button>
        </div>
        <ul id="file-list"></ul>
      </nav>
      <section id="editor-pane">
        <div class="pane-head">
          <span id="editor-file"></span>
          <span id="dirty" class="dirty" hidden>unsaved</span>
          <span id="readonly" class="readonly" hidden>read-only</span>
        </div>
        <div id="recovery" class="recovery" hidden>
          <span id="recovery-text"></span>
          <button type="button" id="recovery-discard" class="link-btn">Discard and use the saved file</button>
        </div>
        <div id="editor-host"><textarea id="editor" spellcheck="false"></textarea></div>
      </section>
      <div id="splitter" role="separator" aria-orientation="vertical" title="Drag to resize"></div>
      <section id="preview-pane">
        <div class="pane-head tabs">
          <button type="button" class="tab is-active" data-tab="pdf">PDF</button>
          <button type="button" class="tab" data-tab="log">Log <span id="log-badge" class="badge" hidden></span></button>
          <span class="spacer"></span>
          <span class="pdf-tools">
            <button type="button" class="icon-btn" id="zoom-out" title="Zoom out">−</button>
            <span id="zoom-label">100%</span>
            <button type="button" class="icon-btn" id="zoom-in" title="Zoom in">+</button>
            <span id="page-label"></span>
            <a id="pdf-open" class="icon-btn" target="_blank" title="Open the PDF in a new tab">↗</a>
          </span>
        </div>
        <div id="pdf-view" class="tab-body"><p class="placeholder">No PDF yet. Compile to see the preview.</p></div>
        <div id="log-view" class="tab-body" hidden>
          <ul id="log-issues"></ul>
          <details id="log-raw-box">
            <summary>Raw log</summary>
            <pre id="log-raw"></pre>
          </details>
        </div>
      </section>
    </main>
  </body>
</html>`);
}

// pdf-viewer.php / pdf-viewer2.php: a PDF of an upload by code and name.
function pdf_url_of(query) {
  let code = query.code ? safe_str(query.code) : "";
  let name = query.name ? U.safe_rel_path(query.name) : "";
  if (!U.is_code(code) || !name) {
    return null;
  }
  let row = db.prepare("SELECT tag FROM SentFiles WHERE code = ?").get(code);
  return U.file_url(`files/${row ? row.tag : "public"}/${code}/${name}`);
}
function pdf_viewer(req, res) {
  let query = req.query;
  let scroll = parseInt(query.scroll, 10) || 0;
  let url = pdf_url_of(query);
  res.type("html").send(`<!DOCTYPE html>
<html lang="ja">
  <head>
    <title>PDF Viewer</title>
    <script type="text/javascript">window.onload = function() { window.scrollTo(0, ${scroll}); }</script>
  </head>
  <body style="margin:0px;padding:0px;background-color:#000000;">
    ${url ? `<iframe src="${h(url)}" style="width:97vw;height:1000vh;margin:0px;padding:0px;"></iframe>` : ""}
  </body>
</html>`);
}
function pdf_viewer2(req, res) {
  let query = req.query;
  let page = parseInt(query.page, 10) || 0;
  if (page > 0) {
    res.cookie("page", String(page));
  } else {
    let m = String(req.headers.cookie || "").match(/(?:^|;\s*)page=(\d+)/);
    page = m ? parseInt(m[1], 10) : 1;
  }
  let url = pdf_url_of(query) || "";
  res.type("html").send(`<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <title>PDF.js</title>
    <script type="module" src="/latex-editor/pdf.js/build/pdf.mjs"></script>
    <script type="module">
      let busy = false;
      let scrollCount = 0;
      let pageNumber = ${page};
      pdfjsLib.GlobalWorkerOptions.workerSrc = "/latex-editor/pdf.js/build/pdf.worker.mjs";
      const loadingTask = pdfjsLib.getDocument({
        url: ${U.js(url)},
        cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@latest/cmaps/',
        cMapPacked: true
      });
      const pdf = await loadingTask.promise;
      const outputScale = window.devicePixelRatio || 1;
      const transform = (outputScale !== 1)? [outputScale, 0, 0, outputScale, 0, 0] : null;
      const scale = 3.0;
      const canvas = document.createElement("canvas");
      canvas.width = 595 * scale;
      canvas.height = 842 * scale;
      canvas.style.width = "100%";
      canvas.style.height = "auto";
      const canvasContext = canvas.getContext("2d");
      document.body.style.backgroundColor = "black";
      document.body.style.width = "100%";
      document.body.style.padding = "0px";
      document.body.style.margin = "0px auto";
      document.body.appendChild(canvas);
      async function printPage(n) {
        try {
          scrollCount = 0;
          if (!busy) {
            busy = true;
            pageNumber = n;
            document.cookie = \`page=\${n}\`;
            const page = await pdf.getPage(n);
            const viewport = page.getViewport({scale});
            page.render({canvasContext, transform, viewport});
            busy = false;
          }
        } catch (e) {
          busy = false;
        }
      }
      printPage(pageNumber);
      window.addEventListener("keydown", function (e) {
        const scroll_top = window.scrollY;
        const scroll_bottom = window.scrollY + window.innerHeight;
        const page_height = window.document.documentElement.scrollHeight;
        if (scroll_bottom >= page_height - 1) {
          if (e.key == "ArrowDown" || e.key == "ArrowRight") printPage(pageNumber + 1);
        }
        if (scroll_top < 1) {
          if (e.key == "ArrowUp" || e.key == "ArrowLeft") {
            if (pageNumber > 1) printPage(pageNumber - 1);
            else alert("これ以上前のページはありません");
          }
        }
      });
      window.addEventListener("wheel", function (e) {
        const scroll_top = window.scrollY;
        const scroll_bottom = window.scrollY + window.innerHeight;
        const page_height = window.document.documentElement.scrollHeight;
        if (scroll_bottom >= page_height - 1 && e.deltaY > 0) {
          scrollCount = scrollCount + 1;
          if (scrollCount > 2) printPage(pageNumber + 1);
        }
        if (scroll_top < 1 && e.deltaY < 0) {
          if (pageNumber > 1) {
            scrollCount = scrollCount - 1;
            if (scrollCount < -2) printPage(pageNumber - 1);
          } else {
            alert("これ以上前のページはありません");
          }
        }
      });
    </script>
  </head>
  <body>
  </body>
</html>`);
}

module.exports = { handle, pdf_viewer, pdf_viewer2 };
