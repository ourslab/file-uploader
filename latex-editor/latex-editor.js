// LaTeX editor: one window with files | editor | PDF / log.
// Talks to the server (server/editor.js) (?api=state|save|compile|store); the PDF pane is pdf-pane.mjs.
//
// Saving: every edit goes to a localStorage draft right away. Nothing is sent while
// typing; after IDLE_MS without input the file is saved on the server and compiled
// (or only saved when Auto is off). When the page is left, unsaved text is sent with
// navigator.sendBeacon; if that does not arrive, the draft is offered back next time.
const IDLE_MS = 2000;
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
  edit_seq: 0,         // increases on every edit
  edited_at: 0,        // time of the last edit (ms); sent as the save revision
  beacon_seq: -1,      // edit_seq already sent with sendBeacon
  compiling: false,
  pending: false,
  idle_timer: null,
  draft_timer: null,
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
    return true;
  } catch (e) {
    return false;
  }
}
function store_remove(key) {
  try {
    localStorage.removeItem("latex-editor:" + key);
  } catch (e) {}
}
function api_url(api) {
  return `/latex-editor/?code=${encodeURIComponent(editor.code)}&top_level=${encodeURIComponent(editor.top_level)}&img_dir=${encodeURIComponent(editor.img_dir)}&api=${api}`;
}
function $(id) {
  return document.getElementById(id);
}
function clock() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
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
  if (!dirty) {
    // Saved (or reverted): the restored draft is no longer something to undo.
    $("recovery").hidden = true;
  }
}

// ---- Drafts (localStorage) ----
function draft_key(name) {
  return `draft:${editor.code}:${editor.tag}:${name}`;
}
function write_draft() {
  clearTimeout(editor.draft_timer);
  if (editor.current_file && editor.dirty) {
    store_set(draft_key(editor.current_file), { text: get_text(), edited_at: editor.edited_at });
  }
}
// Drop the draft once the server has exactly this text.
function clear_draft(name, text) {
  let draft = store_get(draft_key(name), null);
  if (draft && draft.text === text) {
    store_remove(draft_key(name));
  }
}

function on_edit() {
  editor.edit_seq++;
  editor.edited_at = Date.now();
  set_dirty(true);
  clearTimeout(editor.draft_timer);
  editor.draft_timer = setTimeout(write_draft, 300);
  clearTimeout(editor.idle_timer);
  editor.idle_timer = setTimeout(on_idle, IDLE_MS);
}
function on_idle() {
  write_draft();
  if ($("auto-compile").checked) {
    compile();
  } else {
    store_now();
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

// ---- Saving ----
function save_form(name, text, rev) {
  let form = new FormData();
  form.set("file_name", name);
  form.set("file_data", text);
  form.set("rev", String(rev || Date.now()));
  return form;
}
// The engine chosen in the top bar; the server remembers it for the project.
function with_engine(form) {
  form.set("engine", $("engine").value);
  return form;
}
// Save the current file without compiling.
async function store_now() {
  clearTimeout(editor.idle_timer);
  if (!editor.dirty || !editor.current_file || !editor.writable) {
    return;
  }
  let name = editor.current_file;
  let text = get_text();
  write_draft();
  set_status("saving", "");
  try {
    let res = await fetch(api_url("store"), { method: "POST", body: save_form(name, text, editor.edited_at) });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    clear_draft(name, text);
    if (editor.current_file === name && get_text() === text) {
      set_dirty(false);
    }
    set_status(null, `Saved · ${clock()}`);
  } catch (e) {
    set_status("error", "Not saved (kept in this browser): " + e.message);
  }
}
// Leaving the page: hand unsaved text to the browser to deliver after the page is gone.
function flush_on_leave() {
  if (!editor.dirty || !editor.current_file || !editor.writable) {
    return true;
  }
  write_draft();
  if (editor.beacon_seq === editor.edit_seq) {
    return true;
  }
  let sent = navigator.sendBeacon && navigator.sendBeacon(api_url("store"), save_form(editor.current_file, get_text(), editor.edited_at));
  if (sent) {
    editor.beacon_seq = editor.edit_seq;
  }
  return !!sent;
}

// ---- Files ----
function show_recovery(name, draft, server_text) {
  let bar = $("recovery");
  let when = new Date(draft.edited_at || Date.now()).toLocaleString();
  $("recovery-text").textContent = `Restored unsaved changes to ${name} from ${when}.`;
  bar.hidden = false;
  $("recovery-discard").onclick = () => {
    store_remove(draft_key(name));
    if (editor.current_file === name) {
      set_text(server_text);
    }
    bar.hidden = true;
  };
}
async function open_file(name, line=null) {
  if (name === editor.current_file) {
    jump_to_line(line);
    return;
  }
  if (editor.dirty) {
    await store_now();
  }
  $("recovery").hidden = true;
  let file = editor.files.find(f => f.name === name);
  let text = "";
  if (file) {
    let res = await fetch(file.url + "?t=" + Date.now(), { cache: "no-store" });
    text = res.ok ? await res.text() : "";
  }
  editor.current_file = name;
  let draft = store_get(draft_key(name), null);
  if (draft && draft.text !== text) {
    // Changes that never reached the server (page closed, connection lost).
    set_text(draft.text);
    set_dirty(true);
    editor.edited_at = draft.edited_at || Date.now();
    show_recovery(name, draft, text);
    clearTimeout(editor.idle_timer);
    editor.idle_timer = setTimeout(on_idle, IDLE_MS);
  } else {
    if (draft) {
      store_remove(draft_key(name));
    }
    set_text(text);
  }
  $("editor-file").textContent = name;
  store_set(`file:${editor.code}:${editor.top_level}`, name);
  render_files();
  jump_to_line(line);
}
function new_file() {
  let name = prompt("New file name (e.g. chapter1.tex, or chapters/intro.tex for a folder)");
  if (!name) {
    return;
  }
  if (editor.files.some(f => f.name === name)) {
    open_file(name);
    return;
  }
  (async () => {
    if (editor.dirty) {
      await store_now();
    }
    editor.current_file = name;
    set_text("");
    set_dirty(true);
    editor.edited_at = Date.now();
    $("editor-file").textContent = name;
    await compile();
  })();
}
// Files as a tree: names of files in folders contain "/" ("chapters/intro.tex").
// Folders are open unless closed here (remembered per browser).
function render_files() {
  let list = $("file-list");
  list.innerHTML = "";
  let icons = { text: "📄", image: "🖼", binary: "📦" };
  let closed = new Set(store_get(`closed:${editor.code}`, []));
  let root = { dirs: new Map(), files: [] };
  for (let f of editor.files) {
    let parts = f.name.split("/");
    let node = root;
    for (let part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) {
        node.dirs.set(part, { dirs: new Map(), files: [] });
      }
      node = node.dirs.get(part);
    }
    node.files.push(Object.assign({ base: parts[parts.length - 1] }, f));
  }
  let rank = f => (f.name === editor.top_level ? 0 : f.kind === "text" ? 1 : f.kind === "image" ? 2 : 3);
  let indent = (li, depth) => li.style.paddingLeft = (8 + Math.min(depth, 6) * 14) + "px";
  let emit = (node, path, depth) => {
    for (let name of Array.from(node.dirs.keys()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
      let full = path ? `${path}/${name}` : name;
      let open = !closed.has(full);
      let li = document.createElement("li");
      li.className = "file kind-dir" + (open ? " is-open" : "");
      indent(li, depth);
      let a = document.createElement("a");
      a.textContent = name + "/";
      a.title = full + "/";
      a.onclick = () => {
        open ? closed.add(full) : closed.delete(full);
        store_set(`closed:${editor.code}`, Array.from(closed));
        render_files();
      };
      let icon = document.createElement("span");
      icon.className = "file-icon dir-chevron";
      icon.textContent = "▸";
      li.appendChild(icon);
      li.appendChild(a);
      list.appendChild(li);
      if (open) {
        emit(node.dirs.get(name), full, depth + 1);
      }
    }
    for (let f of node.files.sort((a, b) => rank(a) - rank(b) || a.base.localeCompare(b.base, undefined, { numeric: true }))) {
      let li = document.createElement("li");
      li.className = "file kind-" + f.kind + (f.name === editor.current_file ? " is-active" : "");
      indent(li, depth);
      let a = document.createElement("a");
      a.textContent = f.base;
      a.title = f.name + (f.kind === "text" ? "" : " (opens in a new tab)");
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
  };
  emit(root, "", 0);
}

// ---- State from the server ----
function apply_files(state) {
  editor.files = state.files || [];
  if (state.engine) {
    $("engine").value = state.engine;
  }
  editor.writable = !!state.writable;
  $("readonly").hidden = editor.writable;
  if (editor.cm) {
    editor.cm.setOption("readOnly", editor.writable ? false : "nocursor");
  } else {
    editor.textarea.readOnly = !editor.writable;
  }
  $("compile").disabled = !editor.writable;
  $("engine").disabled = !editor.writable;
  render_files();
}
function apply_output(state) {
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
  apply_files(state);
  apply_output(state);
  return state;
}

// ---- Compile ----
function set_status(kind, text) {
  let button = $("compile");
  button.classList.remove("is-compiling", "is-saving", "is-ok", "is-error");
  if (kind) {
    button.classList.add("is-" + kind);
  }
  $("compile-label").textContent = kind == "compiling" ? "Compiling..." : kind == "saving" ? "Saving..." : "Compile";
  $("status").textContent = text || "";
  $("status").className = "status" + (kind ? " status-" + kind : "");
}
async function compile() {
  clearTimeout(editor.idle_timer);
  if (!editor.writable) {
    return;
  }
  write_draft();
  if (editor.compiling) {
    editor.pending = true;
    return;
  }
  editor.compiling = true;
  set_status("compiling", "");
  let seq = editor.edit_seq;
  let name = editor.current_file;
  let text = get_text();
  let send_text = editor.dirty && name;
  try {
    let res = await fetch(api_url(send_text ? "save" : "compile"), {
      method: "POST",
      body: with_engine(send_text ? save_form(name, text, editor.edited_at) : new FormData()),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    let state = await res.json();
    if (send_text) {
      clear_draft(name, text);
      if (editor.current_file === name && get_text() === text) {
        set_dirty(false);
      }
    }
    apply_files(state);
    // Typed again while compiling: this PDF is already out of date and another compile
    // follows, so skip reloading the preview now.
    let superseded = editor.edit_seq !== seq && $("auto-compile").checked;
    if (superseded) {
      set_status(null, "Changes pending...");
      return;
    }
    apply_output(state);
    let issues = parse_log(state.log ? state.log.text : "");
    let errors = issues.filter(i => i.type === "error").length;
    if (state.message) {
      set_status("error", state.message);
    } else if (state.error) {
      set_status("error", errors ? `${errors} error${errors > 1 ? "s" : ""} · ${clock()}` : `Compile failed · ${clock()}`);
      if (!state.pdf_updated) {
        show_tab("log");
      }
    } else {
      set_status("ok", `Saved and compiled · ${clock()}`);
    }
  } catch (e) {
    set_status("error", "Not saved (kept in this browser): " + e.message);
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
  $("engine").addEventListener("change", () => compile());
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
  // Leaving the page: send unsaved text with sendBeacon (also when the tab is hidden,
  // which is often the last event on mobile). Only ask the user to stay if that fails;
  // the localStorage draft is restored on the next visit either way.
  window.addEventListener("pagehide", flush_on_leave);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flush_on_leave();
    }
  });
  window.addEventListener("beforeunload", e => {
    if (!flush_on_leave()) {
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
