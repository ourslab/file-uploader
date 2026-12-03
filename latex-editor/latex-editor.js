// LaTeX editor: one window with files | editor | PDF / log.
// Talks to latex-editor.php (?api=state|save|compile); the PDF pane is pdf-pane.mjs.
let editor = {
  code: "",
  tag: "",
  top_level: "",
  img_dir: "fig",
  cm: null,            // CodeMirror instance, or null when the CDN could not be loaded
  textarea: null,
  current_file: "",
  files: [],
  writable: true,
  dirty: false,
  compiling: false,
  pending: false,
  auto_timer: null,
  pdf_mtime: null,
  uploader_loads: 0,
};

function store_get(key, fallback) {
  try {
    let v = localStorage.getItem("latex-editor:" + key);
    return v === null ? fallback : JSON.parse(v);
  } catch (e) {
    return fallback;
  }
}
function store_set(key, value) {
  try {
    localStorage.setItem("latex-editor:" + key, JSON.stringify(value));
  } catch (e) {}
}
function api_url(api) {
  return `/latex-editor/?code=${encodeURIComponent(editor.code)}&top_level=${encodeURIComponent(editor.top_level)}&img_dir=${encodeURIComponent(editor.img_dir)}&api=${api}`;
}
function $(id) {
  return document.getElementById(id);
}

// ---- Editor text ----
function get_text() {
  return editor.cm ? editor.cm.getValue() : editor.textarea.value;
}
function set_text(text) {
  if (editor.cm) {
    editor.cm.setValue(text);
    editor.cm.clearHistory();
  } else {
    editor.textarea.value = text;
  }
  set_dirty(false);
}
function set_dirty(dirty) {
  editor.dirty = dirty;
  $("dirty").hidden = !dirty;
}
function on_edit() {
  set_dirty(true);
  if ($("auto-compile").checked) {
    clearTimeout(editor.auto_timer);
    editor.auto_timer = setTimeout(compile, 1000);
  }
}
function setup_editor() {
  editor.textarea = $("editor");
  if (window.CodeMirror) {
    editor.cm = CodeMirror.fromTextArea(editor.textarea, {
      mode: "stex",
      lineNumbers: true,
      lineWrapping: true,
      indentUnit: 2,
      tabSize: 2,
      extraKeys: {
        "Ctrl-S": () => compile(),
        "Cmd-S": () => compile(),
        "Ctrl-Enter": () => compile(),
        "Cmd-Enter": () => compile(),
      },
    });
    editor.cm.on("change", (cm, change) => {
      if (change.origin !== "setValue") {
        on_edit();
      }
    });
  } else {
    editor.textarea.addEventListener("input", on_edit);
  }
  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && (e.key == "s" || e.key == "Enter")) {
      e.preventDefault();
      compile();
    }
  });
}
function jump_to_line(line) {
  if (!line) {
    return;
  }
  if (editor.cm) {
    let n = Math.max(0, line - 1);
    editor.cm.setCursor({ line: n, ch: 0 });
    editor.cm.scrollIntoView({ line: n, ch: 0 }, 120);
    editor.cm.addLineClass(n, "background", "flash-line");
    setTimeout(() => editor.cm.removeLineClass(n, "background", "flash-line"), 1500);
    editor.cm.focus();
  } else {
    let lines = editor.textarea.value.split("\n");
    let pos = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    editor.textarea.focus();
    editor.textarea.setSelectionRange(pos, pos);
  }
}

// ---- Files ----
async function open_file(name, line=null) {
  if (name === editor.current_file) {
    jump_to_line(line);
    return;
  }
  if (editor.dirty) {
    await compile();
  }
  let file = editor.files.find(f => f.name === name);
  let text = "";
  if (file) {
    let res = await fetch(file.url + "?t=" + Date.now(), { cache: "no-store" });
    text = res.ok ? await res.text() : "";
  }
  editor.current_file = name;
  set_text(text);
  $("editor-file").textContent = name;
  store_set(`file:${editor.code}:${editor.top_level}`, name);
  render_files();
  jump_to_line(line);
}
function new_file() {
  let name = prompt("New file name (e.g. chapter1.tex)");
  if (!name) {
    return;
  }
  if (editor.files.some(f => f.name === name)) {
    open_file(name);
    return;
  }
  (async () => {
    if (editor.dirty) {
      await compile();
    }
    editor.current_file = name;
    set_text("");
    set_dirty(true);
    $("editor-file").textContent = name;
    await compile();
  })();
}
function render_files() {
  let list = $("file-list");
  list.innerHTML = "";
  let icons = { text: "📄", image: "🖼", binary: "📦" };
  let sorted = editor.files.slice().sort((a, b) => {
    let rank = f => (f.name === editor.top_level ? 0 : f.kind === "text" ? 1 : f.kind === "image" ? 2 : 3);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
  for (let f of sorted) {
    let li = document.createElement("li");
    li.className = "file kind-" + f.kind + (f.name === editor.current_file ? " is-active" : "");
    let a = document.createElement("a");
    a.textContent = f.name;
    a.title = f.kind === "text" ? "Open in the editor" : "Open in a new tab";
    if (f.kind === "text") {
      a.onclick = () => open_file(f.name);
    } else {
      a.href = f.url;
      a.target = "_blank";
    }
    let icon = document.createElement("span");
    icon.className = "file-icon";
    icon.textContent = icons[f.kind] || "📄";
    li.appendChild(icon);
    li.appendChild(a);
    if (f.name === editor.top_level) {
      let tag = document.createElement("span");
      tag.className = "main-tag";
      tag.textContent = "main";
      li.appendChild(tag);
    }
    list.appendChild(li);
  }
}

// ---- State from the server ----
function apply_state(state) {
  editor.files = state.files || [];
  editor.writable = !!state.writable;
  $("readonly").hidden = editor.writable;
  if (editor.cm) {
    editor.cm.setOption("readOnly", editor.writable ? false : "nocursor");
  } else {
    editor.textarea.readOnly = !editor.writable;
  }
  $("compile").disabled = !editor.writable;
  render_files();
  render_log(state.log ? state.log.text : "");
  if (state.pdf) {
    $("pdf-open").href = state.pdf.url;
    if (state.pdf.mtime !== editor.pdf_mtime) {
      editor.pdf_mtime = state.pdf.mtime;
      show_pdf(state.pdf.url + "?t=" + state.pdf.mtime);
    }
  }
}
function show_pdf(url) {
  if (window.pdf_pane) {
    window.pdf_pane.load(url);
  } else {
    window.pdf_pending_url = url;
  }
}
async function load_state() {
  let res = await fetch(api_url("state"), { cache: "no-store" });
  let state = await res.json();
  apply_state(state);
  return state;
}

// ---- Compile ----
function set_status(kind, text) {
  let button = $("compile");
  button.classList.remove("is-compiling", "is-ok", "is-error");
  if (kind) {
    button.classList.add("is-" + kind);
  }
  $("compile-label").textContent = kind == "compiling" ? "Compiling..." : "Compile";
  $("status").textContent = text || "";
  $("status").className = "status" + (kind ? " status-" + kind : "");
}
async function compile() {
  clearTimeout(editor.auto_timer);
  if (!editor.writable) {
    return;
  }
  if (editor.compiling) {
    editor.pending = true;
    return;
  }
  editor.compiling = true;
  set_status("compiling", "");
  let form = new FormData();
  let api = "compile";
  if (editor.current_file) {
    api = "save";
    form.set("file_name", editor.current_file);
    form.set("file_data", get_text());
  }
  let saved_text = get_text();
  try {
    let res = await fetch(api_url(api), { method: "POST", body: form });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    let state = await res.json();
    if (get_text() === saved_text) {
      set_dirty(false);
    }
    apply_state(state);
    let issues = parse_log(state.log ? state.log.text : "");
    let errors = issues.filter(i => i.type === "error").length;
    let time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    if (state.message) {
      set_status("error", state.message);
    } else if (state.error) {
      set_status("error", errors ? `${errors} error${errors > 1 ? "s" : ""} · ${time}` : `Compile failed · ${time}`);
      if (!state.pdf_updated) {
        show_tab("log");
      }
    } else {
      set_status("ok", `Compiled · ${time}`);
    }
  } catch (e) {
    set_status("error", "Could not reach the server: " + e.message);
  } finally {
    editor.compiling = false;
    if (editor.pending) {
      editor.pending = false;
      compile();
    }
  }
}

// ---- Log ----
// Best-effort parser for TeX logs: errors ("! ..." with "l.<n>", or file:line: with
// -file-line-error), LaTeX/package warnings and over/underfull boxes.
function parse_log(text) {
  let issues = [];
  if (!text) {
    return issues;
  }
  let lines = text.split(/\r?\n/);
  // TeX prints "(./file.tex" when it opens a file and ")" when it closes it. Track
  // every parenthesis so the file an error belongs to is the innermost open .tex file.
  let stack = [];
  let current_file = editor.top_level;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    let m;
    if (!line.startsWith("! ") && !/^l\.\d+/.test(line)) {
      for (let token of line.matchAll(/\(([^()\s]*)|\)/g)) {
        if (token[0] === ")") {
          stack.pop();
        } else {
          let name = token[1].replace(/^\.\//, "");
          stack.push(/\.tex$/.test(name) ? name : null);
        }
      }
      let open = stack.filter(f => f);
      current_file = open.length ? open[open.length - 1] : editor.top_level;
    }
    if ((m = line.match(/^(?:\.\/)?([^:\s]+\.tex):(\d+): (.*)$/))) {
      issues.push({ type: "error", file: m[1], line: parseInt(m[2]), message: m[3] });
    } else if (line.startsWith("! ")) {
      let message = line.slice(2);
      let at = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 30); j++) {
        let l = lines[j].match(/^l\.(\d+)\s?(.*)$/);
        if (l) {
          at = parseInt(l[1]);
          if (l[2]) {
            message += " — " + l[2].trim();
          }
          break;
        }
      }
      issues.push({ type: "error", file: current_file, line: at, message: message });
    } else if ((m = line.match(/^(LaTeX|Package [\w-]+|Class [\w-]+) Warning: (.*)$/))) {
      let message = m[2];
      for (let j = i + 1; j < lines.length && lines[j].trim() !== "" && !/[.)]$/.test(message); j++) {
        message += " " + lines[j].replace(/^\([\w-]+\)\s*/, "").trim();
      }
      let at = message.match(/on input line (\d+)/);
      issues.push({ type: "warning", file: current_file, line: at ? parseInt(at[1]) : null, message: message });
    } else if ((m = line.match(/^(Overfull|Underfull) \\([hv])box (.*?)(?: in paragraph at lines (\d+)--\d+| detected at line (\d+)|$)/))) {
      issues.push({ type: "box", file: current_file, line: parseInt(m[4] || m[5]) || null, message: `${m[1]} \\${m[2]}box ${m[3]}` });
    }
  }
  return issues;
}
function render_log(text) {
  $("log-raw").textContent = text || "(no log yet)";
  let issues = parse_log(text);
  let list = $("log-issues");
  list.innerHTML = "";
  for (let issue of issues) {
    let li = document.createElement("li");
    li.className = "issue issue-" + issue.type;
    let where = document.createElement("span");
    where.className = "issue-where";
    where.textContent = issue.line ? `${issue.file}:${issue.line}` : issue.file;
    let msg = document.createElement("span");
    msg.className = "issue-message";
    msg.textContent = issue.message;
    li.appendChild(where);
    li.appendChild(msg);
    if (issue.line) {
      li.title = "Jump to this line";
      li.onclick = () => {
        let target = editor.files.some(f => f.name === issue.file) ? issue.file : editor.current_file;
        open_file(target, issue.line);
      };
    }
    list.appendChild(li);
  }
  if (issues.length === 0) {
    let li = document.createElement("li");
    li.className = "issue issue-none";
    li.textContent = text ? "No errors or warnings found in the log." : "No log yet.";
    list.appendChild(li);
  }
  let errors = issues.filter(i => i.type === "error").length;
  let warnings = issues.length - errors;
  let badge = $("log-badge");
  badge.hidden = issues.length === 0;
  badge.textContent = errors || warnings;
  badge.className = "badge" + (errors ? " badge-error" : "");
  $("log-raw-box").open = issues.length === 0 && !!text;
}

// ---- Layout ----
function show_tab(name) {
  document.querySelectorAll("#preview-pane .tab").forEach(t => t.classList.toggle("is-active", t.dataset.tab === name));
  $("pdf-view").hidden = name !== "pdf";
  $("log-view").hidden = name !== "log";
  document.querySelector(".pdf-tools").style.visibility = name === "pdf" ? "visible" : "hidden";
}
function setup_splitter() {
  let workspace = $("workspace");
  let width = store_get("preview-width", null);
  if (width) {
    workspace.style.setProperty("--preview-w", width + "px");
  }
  let splitter = $("splitter");
  splitter.addEventListener("pointerdown", e => {
    splitter.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    let move = ev => {
      let rect = workspace.getBoundingClientRect();
      let w = Math.min(Math.max(rect.right - ev.clientX, 240), rect.width - 360);
      workspace.style.setProperty("--preview-w", w + "px");
      width = w;
    };
    let up = () => {
      splitter.removeEventListener("pointermove", move);
      splitter.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
      store_set("preview-width", width);
      if (editor.cm) {
        editor.cm.refresh();
      }
    };
    splitter.addEventListener("pointermove", move);
    splitter.addEventListener("pointerup", up);
  });
}

window.addEventListener("load", async function() {
  setup_editor();
  setup_splitter();
  $("project-file").textContent = editor.top_level;
  document.querySelectorAll("#preview-pane .tab").forEach(t => t.addEventListener("click", () => show_tab(t.dataset.tab)));
  $("compile").addEventListener("click", compile);
  $("new-file").addEventListener("click", new_file);
  let auto = $("auto-compile");
  auto.checked = store_get("auto-compile", true);
  auto.addEventListener("change", () => store_set("auto-compile", auto.checked));
  // The embedded uploader reloads after each upload; refresh the files and recompile.
  $("uploader").addEventListener("load", async () => {
    editor.uploader_loads++;
    if (editor.uploader_loads > 1) {
      await load_state();
      compile();
    }
  });
  window.addEventListener("beforeunload", e => {
    if (editor.dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  await load_state();
  let last = store_get(`file:${editor.code}:${editor.top_level}`, editor.top_level);
  await open_file(editor.files.some(f => f.name === last) ? last : editor.top_level);
  if (!editor.pdf_mtime && editor.writable) {
    compile();
  }
});
