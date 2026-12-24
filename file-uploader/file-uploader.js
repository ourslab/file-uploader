let user_name = "Unknown";
let key_last = "Key_Q";
let background_url = "";
let is_removable_tag = true;
let reload_span = 60000;
let reload_event = null;
let notice_cancel = false;
let notice_event = null;
let notice_hidden = null;
let busy_count = 0;
let embed_mode = false;
let upload_max_files = 20;   // files per upload request, set by the server
let upload_max_bytes = 0;    // bytes per upload request (0: unlimited), set by the server
function add_info(str, cls) {
  if (embed_mode) {
    // The embedded upload button is too small to show messages; only warnings matter.
    if (cls == "warn") {
      alert(new DOMParser().parseFromString(str, "text/html").body.textContent);
    }
    return null;
  }
  let info = document.getElementById("info").children[0];
  let li = document.createElement("li");
  li.title = "Shift + click to dismiss";
  li.innerHTML = "<p class=\""+cls+"\">"+str+"</p>";
  li.onclick = function() { li.remove(); };
  info.appendChild(li);
  return li;
}
function add_message(str) {
  add_info(str, "msg");
}
function add_warning(str) {
  add_info(str, "warn");
}
function show_busy(text) {
  busy_count++;
  document.getElementById("busy-text").textContent = text;
  document.getElementById("busy").classList.add("is-visible");
}
function hide_busy() {
  busy_count = Math.max(0, busy_count - 1);
  if (busy_count == 0) {
    document.getElementById("busy").classList.remove("is-visible");
  }
}
// Popup for command failures. Title and detail are shown as plain text.
function show_error_popup(title, detail) {
  if (embed_mode) {
    alert(title + "\n\n" + (detail || ""));
    return;
  }
  let popup = document.getElementById("error-popup");
  let pre = document.getElementById("error-popup-detail");
  if (popup.classList.contains("is-visible")) {
    pre.textContent += "\n\n----\n" + title + "\n" + (detail || "");
    return;
  }
  document.getElementById("error-popup-title").textContent = title;
  pre.textContent = detail || "(no output)";
  popup.classList.add("is-visible");
  reload_clear();
}
function close_error_popup() {
  if (embed_mode) {
    return;
  }
  document.getElementById("error-popup").classList.remove("is-visible");
  setup_next_reload();
}
function copy_error_popup() {
  let text = document.getElementById("error-popup-title").textContent + "\n" + document.getElementById("error-popup-detail").textContent;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text);
  }
}
// Notices (e.g. birthdays) appear one after another as a card in the middle of the
// page: the page dims, the card fades in, stays a few seconds and fades out. Click
// anywhere to close it; the text also stays in the messages at the bottom.
let notice_queue = [];
let notice_showing = false;
function add_notice(str, img, tried=0) {
  if (tried == 0) {
    add_info(str, "notice");
  }
  if (embed_mode || notice_cancel) {
    return;
  }
  notice_queue.push([str, img]);
  if (!notice_showing) {
    show_next_notice();
  }
}
function show_next_notice() {
  let notice = document.getElementById("notice");
  let next = notice_queue.shift();
  if (!notice || !next) {
    notice_showing = false;
    return;
  }
  notice_showing = true;
  let [str, img] = next;
  let card = notice.children[0];
  card.innerHTML = "";
  if (img) {
    let pic = document.createElement("img");
    pic.src = img;
    pic.alt = "";
    card.appendChild(pic);
  }
  let text = document.createElement("span");
  text.innerHTML = str;
  card.appendChild(text);
  let close = () => {
    clearTimeout(notice_hidden);
    notice.onclick = null;
    notice.classList.remove("is-visible");
    // Wait for the fade-out before the next one.
    setTimeout(() => {
      notice.style.display = "none";
      show_next_notice();
    }, 450);
  };
  notice.onclick = close;
  notice.style.display = "flex";
  requestAnimationFrame(() => requestAnimationFrame(() => notice.classList.add("is-visible")));
  notice_hidden = setTimeout(close, 3500);
}
function reload_clear(e=null) {
  if (reload_event) {
    clearTimeout(reload_event);
    reload_event = null;
    console.log("Auto reload event is canceled.");
  }
}
function create_form() {
  let form = document.createElement("form");
  form.method = "POST";
  form.action = location.href;
  return form;
}
function create_form_input(name, value) {
  let form_input = document.createElement("input");
  form_input.type = "hidden";
  form_input.name = name;
  form_input.value = value;
  return form_input;
}
function show_background(url, update=true) {
  if (update) {
    background_url = url;
  }
  if (url) {
    document.getElementById("body").style = "background-image: url(\""+url+"\");";
  }
}
function set_background(bg_url=null) {
  let bg_note;
  if (!bg_url) {
    bg_url = prompt("URL");
  }
  if (bg_url) {
    bg_note = prompt("Note");
    document.body.appendChild(bg_form = create_form());
    bg_form.appendChild(create_form_input("background-set-url", bg_url));
    bg_form.appendChild(create_form_input("background-set-note", bg_note));
    return bg_form.submit();
  }
}
function background_reset(bg_id) {
  ajax_post_action({ "background-reset": bg_id });
}
function add_link() {
  reload_clear();
  let link_url = prompt("URL");
  if (link_url) {
    let link_name = prompt("Display name");
    if (link_name) {
      document.body.appendChild(link_form = create_form());
      link_form.appendChild(create_form_input("link-url", link_url));
      link_form.appendChild(create_form_input("link-name", link_name));
      return link_form.submit();
    } 
  }
  ajax_reload();
}
function delete_link() {
  reload_clear();
  let link_id = prompt("Link ID");
  if (link_id) {
    document.body.appendChild(link_form = create_form());
    link_form.appendChild(create_form_input("dellink-id", link_id));
    return link_form.submit();
  }
  ajax_reload();
}
function change_tag() {
  reload_clear();
  let tag = prompt("Create new tag");
  if (tag) {
    location.href = `/file-uploader/?tag=${tag}`;
  } else {
    location.href = location.href;
  }
}
// Upload overlay only for drags from outside the page (files or URLs),
// not for rows dragged onto a tag.
function is_external_drag(e) {
  let types = Array.from(e.dataTransfer ? e.dataTransfer.types : []);
  return !types.includes(MOVE_TYPE);
}
// Where dropped files go: onto a file, next to it in the same upload; onto a folder,
// into it; anywhere else, a new upload. Returns {code, dir, row, label} or null.
function drop_target_of(el) {
  if (embed_mode || /[?&]trash(=|&|$)/.test(location.search) || /[?&]code=/.test(location.search)) {
    return null;
  }
  let row = el && el.closest ? el.closest("#body .file-list .file-row") : null;
  // Only rows of an upload the user may change (they have a checkbox).
  if (!row || !row.querySelector(".file-check, .folder-check")) {
    return null;
  }
  let folder = row.classList.contains("folder-row");
  let dir = folder ? row.dataset.folder : (row.dataset.dir || "");
  let date = row.querySelector(".code-select");
  return {
    code: row.dataset.code,
    dir: dir,
    row: row,
    folder: folder,
    date: date ? date.textContent.trim() : row.dataset.code,
  };
}
function show_drop_target(target) {
  let screen = document.getElementById("file-uploader-screen");
  let hint = screen.querySelector(".drop-hint > span");
  let box = screen.querySelector(".drop-box");
  if (!box) {
    box = document.createElement("div");
    box.className = "drop-box";
    screen.appendChild(box);
  }
  if (!target) {
    hint.textContent = "Drop here to make a new upload";
  } else if (target.dir) {
    hint.textContent = `Add into ${target.dir}/ of the upload ${target.date}`;
  } else {
    hint.textContent = `Add to the upload ${target.date}`;
  }
  screen.classList.toggle("has-target", !!target);
  if (!target) {
    box.hidden = true;
    return;
  }
  // The box covers the folder row and its open contents, or the rows in the same folder.
  let rows = Array.from(document.querySelectorAll("#body .file-row")).filter(r => r.offsetParent !== null && r.dataset.code === target.row.dataset.code && (target.folder ? r === target.row || in_folder(r, target.row) : (r.dataset.dir || "") === target.dir && !r.classList.contains("folder-row") || r === target.row));
  if (rows.length == 0) {
    box.hidden = true;
    return;
  }
  let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
  rows.forEach(r => {
    let rect = r.getBoundingClientRect();
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
  });
  Object.assign(box.style, { top: `${top}px`, left: `${left}px`, width: `${right - left}px`, height: `${bottom - top}px` });
  box.hidden = false;
}
function hide_upload_screen() {
  let screen = document.getElementById("file-uploader-screen");
  screen.style["display"] = "none";
  if (!embed_mode) {
    show_drop_target(null);
  }
}
function upload_dragover(e) {
  if (!is_external_drag(e)) {
    return;
  }
  e.preventDefault();
  document.getElementById("file-uploader-screen").style["display"] = "block";
  if (!embed_mode) {
    show_drop_target(drop_target_of(e.target));
  }
}
async function file_uploader_screen(e) {
  e.preventDefault();
  if (!is_external_drag(e)) {
    return;
  }
  let target = embed_mode ? null : drop_target_of(e.target);
  hide_upload_screen();
  let dt = e.dataTransfer;
  // Entries must be taken synchronously, before the first await.
  let entries = Array.from(dt.items || []).filter(i => i.kind == "file").map(i => i.webkitGetAsEntry ? i.webkitGetAsEntry() : null).filter(Boolean);
  let files = Array.from(dt.files || []);
  let url = files.length ? "" : dt.getData("text/plain");
  if (entries.some(en => en.isDirectory)) {
    document.getElementById("file-uploader-screen").style["display"] = "none";
    show_busy("Reading folders...");
    let items;
    try {
      items = await items_from_entries(entries);
    } finally {
      hide_busy();
    }
    upload_items(items, target);
  } else if (files.length) {
    upload_items(files.map(f => ({ file: f, path: f.name })), target);
  } else if (url) {
    let res = await fetch(url, {mode: 'cors'});
    if (res.ok) {
      let file = new File([await res.arrayBuffer()], res.url.split('/').pop());
      upload_items([{ file: file, path: file.name }], target);
    } else {
      show_error_popup(`Failed to fetch '${res.url}'`, `HTTP ${res.status} ${res.statusText}`);
    }
  }
}
// Walk dropped folders. readEntries returns at most 100 entries per call.
async function items_from_entries(entries) {
  let items = [];
  let read_all = reader => new Promise((resolve, reject) => {
    let all = [];
    let next = () => reader.readEntries(batch => {
      if (batch.length == 0) {
        resolve(all);
      } else {
        all.push(...batch);
        next();
      }
    }, reject);
    next();
  });
  let walk = async entry => {
    if (entry.isFile) {
      let file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      items.push({ file: file, path: entry.fullPath.replace(/^\/+/, "") });
    } else if (entry.isDirectory) {
      for (let child of await read_all(entry.createReader())) {
        await walk(child);
      }
    }
  };
  for (let entry of entries) {
    await walk(entry);
  }
  return items;
}

// Fetch helper: a non-2xx response is shown in the error popup.
function fetch_html(url, options) {
  return fetch(url, options).then(response => response.text().then(text => {
    if (!response.ok) {
      let doc = new DOMParser().parseFromString(text, "text/html");
      let detail = (doc.body ? doc.body.textContent : text).trim();
      throw { popup: true, title: `Server error ${response.status} ${response.statusText}`, detail: detail };
    }
    return text;
  }));
}
function show_fetch_error(label, err) {
  if (err && err.popup) {
    show_error_popup(label + ": " + err.title, err.detail);
  } else {
    show_error_popup(label, String(err));
  }
}
function file_convert(file_id, conv_id, button) {
  let menu = button ? button.closest("details") : null;
  if (menu) {
    menu.open = false;
  }
  if (!is_removable_tag) {
    let proceed = confirm("You cannot remove the converted file. Would you still like to continue?");
    if (!proceed) {
      setup_next_reload();
      return;
    }
  }
  let label = button ? button.childNodes[0].textContent : conv_id;
  ajax_post_action({ "convert": conv_id, "convert-file": file_id }, `${label}...`);
}

// Ajax post action helper
function ajax_post_action(params, busy_text=null) {
  reload_clear();
  let formData = new FormData();
  for (let key in params) {
    formData.append(key, params[key]);
  }
  
  if (busy_text) {
    show_busy(busy_text);
  }
  let url = location.href + (location.href.includes('?') ? '&' : '?') + 'ajax=1';
  fetch_html(url, {
    method: 'POST',
    body: formData
  })
  .then(html => {
    update_body_html(html);
  })
  .catch(err => {
    show_fetch_error("Action failed", err);
    ajax_reload();
  })
  .finally(() => {
    if (busy_text) {
      hide_busy();
    }
  });
}

// Ajax reload list
function ajax_reload() {
  reload_clear();
  // Do not rebuild the list while the user is choosing from a menu or waiting for a job.
  // ...nor while typing in the filter (the rebuilt list would take the focus away).
  let typing_filter = document.activeElement && document.activeElement.id == "file-filter";
  if (typing_filter || busy_count > 0 || selected_ids().length > 0 || document.querySelector("#body details[open]") || document.getElementById("error-popup").classList.contains("is-visible")) {
    setup_next_reload();
    return;
  }
  let url = location.href + (location.href.includes('?') ? '&' : '?') + 'ajax=1';
  fetch_html(url)
  .then(html => {
    update_body_html(html);
  })
  .catch(err => {
    console.error("Failed to reload list:", err);
    setup_next_reload();
  });
}

// Update body content and process messages
function update_body_html(html) {
  // Clear old non-system messages
  let info = document.getElementById("info");
  if (info && info.children[0]) {
    let nonSystemLis = info.children[0].querySelectorAll('li:not(.system-msg)');
    nonSystemLis.forEach(li => li.remove());
  }

  let parser = new DOMParser();
  let doc = parser.parseFromString(html, 'text/html');
  
  let data = null;
  let ajaxMessages = doc.getElementById('ajax-messages');
  if (ajaxMessages) {
    data = JSON.parse(ajaxMessages.getAttribute('data-messages') || '{}');
    if (data.msg) {
      data.msg.forEach(str => add_message(str));
    }
    if (data.warn) {
      data.warn.forEach(str => add_warning(str));
    }
    if (data.notice) {
      data.notice.forEach(item => add_notice(item[0], item[1], 0));
    }
    if (data.error) {
      data.error.forEach(item => show_error_popup(item[0], item[1]));
    }
    if (data.server_messages) {
      sync_server_messages(data.server_messages);
    }
    ajaxMessages.remove();
  }
  
  hide_preview();
  document.getElementById("body").innerHTML = doc.body.innerHTML;
  last_checked = null;
  apply_collapsed_codes();
  
  if (background_url) {
    show_background(background_url, false);
  }
  
  setup_next_reload();
  return data;
}

// Setup next auto-reload timer
function setup_next_reload() {
  reload_clear();
  if (reload_span > 0) {
    reload_event = setTimeout(ajax_reload, reload_span);
  }
}

// File inputs: plain files, or a whole folder (webkitdirectory) with relative paths.
function file_send(e=null) {
  let input = e && e.target && e.target.files ? e.target : null;
  let files = input ? Array.from(input.files) : [];
  if (input) {
    input.value = "";
  }
  upload_items(files.map(f => ({ file: f, path: f.webkitRelativePath || f.name })));
}
// System files that come along with folders and are never wanted.
function is_junk_path(path) {
  return path.split("/").some(p => /^(\.DS_Store|Thumbs\.db|desktop\.ini|__MACOSX)$/i.test(p) || /^\._/.test(p));
}
// Split an upload into requests that stay under the server's limits per request.
function upload_batches(items) {
  let limit_bytes = upload_max_bytes > 0 ? upload_max_bytes * 0.9 : Infinity;
  let limit_files = Math.max(1, upload_max_files);
  let batches = [];
  let batch = [];
  let bytes = 0;
  for (let item of items) {
    if (batch.length && (batch.length >= limit_files || bytes + item.file.size > limit_bytes)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += item.file.size;
  }
  if (batch.length) {
    batches.push(batch);
  }
  return batches;
}
// items: [{file, path}], path being "name.ext" or "folder/sub/name.ext". All requests
// go into one upload (code): the first creates it, the rest continue it.
// target (from drop_target_of): add the files to that upload, under target.dir.
async function upload_items(items, target=null) {
  reload_clear();
  document.getElementById("file-uploader-screen").style["display"] = "none";
  items = items.filter(it => !is_junk_path(it.path));
  if (items.length == 0) {
    ajax_reload();
    return;
  }
  if (target) {
    items = items.map(it => ({ file: it.file, path: target.dir ? `${target.dir}/${it.path}` : it.path }));
    // Files of that upload with the same name are replaced; ask first.
    let norm = p => p.replace(/ /g, "_");
    let existing = new Set(Array.from(document.querySelectorAll("#body .file-row[data-name]")).filter(r => r.dataset.code === target.code).map(r => r.dataset.name));
    let replaced = items.filter(it => existing.has(norm(it.path))).map(it => norm(it.path));
    if (replaced.length && !confirm(`These files of the upload ${target.date} will be replaced:\n\n${replaced.slice(0, 10).join("\n")}${replaced.length > 10 ? `\n... (${replaced.length} files)` : ""}\n\nContinue?`)) {
      ajax_reload();
      return;
    }
  }
  if (!is_removable_tag) {
    if (!confirm("You cannot remove the file you sent. Would you still like to continue?")) {
      ajax_reload();
      return;
    }
  }
  // One upload at a time; a paste or drop during an upload waits for it.
  upload_chain = upload_chain.then(() => send_upload(items, target));
  return upload_chain;
}
let upload_chain = Promise.resolve();
let upload_state = null;
async function send_upload(items, target) {
  let batches = upload_batches(items);
  let url = location.href + (location.href.includes('?') ? '&' : '?') + 'ajax=1';
  let code = null;
  let sent = 0;
  let total_bytes = items.reduce((n, it) => n + it.file.size, 0);
  let done_bytes = 0;
  let state = upload_state = { xhr: null, cancelled: false, started: performance.now() };
  // show_busy and the progress card both keep the list from reloading meanwhile
  // (busy_count, see ajax_reload).
  let reload_after = false;
  if (embed_mode) {
    show_busy("Uploading...");
  } else {
    busy_count++;
    show_upload_progress(state, items.length, total_bytes);
  }
  try {
    for (let i = 0; i < batches.length; i++) {
      let form = new FormData();
      let batch_bytes = 0;
      for (let it of batches[i]) {
        form.append('files[]', it.file, it.file.name);
        form.append('paths[]', it.path);
        batch_bytes += it.file.size;
      }
      if (code) {
        form.append('upload-code', code);
      } else if (target) {
        form.append('upload-into', target.code);
      }
      form.append('upload-final', i == batches.length - 1 ? "1" : "0");
      form.append('upload-total', String(items.length));
      let html = await xhr_post(url, form, state, (loaded, total) => {
        // loaded counts the whole request; scale it to the files of this batch.
        update_upload_progress(state, sent, items.length, done_bytes + (total > 0 ? batch_bytes * loaded / total : 0), total_bytes, loaded >= total);
      });
      let data = update_body_html(html);
      code = code || (data && data.upload_code);
      sent += batches[i].length;
      done_bytes += batch_bytes;
      update_upload_progress(state, sent, items.length, done_bytes, total_bytes, false);
      if (!code) {
        // Nothing was stored (the reason is in the messages); do not go on.
        break;
      }
    }
    if (embed_mode) {
      // Reloading fires the iframe load event; the LaTeX editor recompiles on it.
      location.reload();
    }
  } catch (err) {
    if (err && err.cancelled) {
      if (sent > 0) {
        add_warning(`Upload cancelled. ${sent} of ${items.length} files had already been uploaded and were kept.`);
      } else {
        add_message("Upload cancelled.");
      }
    } else {
      show_fetch_error(sent ? `Upload stopped after ${sent} of ${items.length} files` : "Upload failed", err);
    }
    reload_after = true;
  } finally {
    upload_state = null;
    if (embed_mode) {
      hide_busy();
    } else {
      busy_count = Math.max(0, busy_count - 1);
      hide_upload_progress();
    }
    if (reload_after) {
      ajax_reload();
    }
  }
}
// POST with upload progress (fetch has none). Rejects like fetch_html, or with
// {cancelled: true} when state.cancelled is set.
function xhr_post(url, form, state, on_progress) {
  return new Promise((resolve, reject) => {
    let xhr = new XMLHttpRequest();
    state.xhr = xhr;
    xhr.open("POST", url);
    xhr.upload.onprogress = e => on_progress(e.loaded, e.lengthComputable ? e.total : 0);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.responseText);
      } else {
        let doc = new DOMParser().parseFromString(xhr.responseText, "text/html");
        let detail = (doc.body ? doc.body.textContent : xhr.responseText).trim();
        reject({ popup: true, title: `Server error ${xhr.status} ${xhr.statusText}`, detail: detail });
      }
    };
    xhr.onerror = () => reject(state.cancelled ? { cancelled: true } : new Error("The connection to the server failed."));
    xhr.onabort = () => reject({ cancelled: true });
    if (state.cancelled) {
      reject({ cancelled: true });
      return;
    }
    xhr.send(form);
  });
}
function cancel_upload() {
  if (upload_state) {
    upload_state.cancelled = true;
    if (upload_state.xhr) {
      upload_state.xhr.abort();
    }
  }
}
function format_bytes(n) {
  if (n < 1024) {
    return `${Math.round(n)} B`;
  }
  let units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < units.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}
function format_duration(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) {
    return `${sec} s`;
  }
  let m = Math.floor(sec / 60);
  if (m < 60) {
    return `${m} min ${sec % 60} s`;
  }
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
function show_upload_progress(state, count, total_bytes) {
  let box = document.getElementById("upload-progress");
  if (!box) {
    box = document.createElement("div");
    box.id = "upload-progress";
    box.setAttribute("role", "status");
    box.innerHTML = `
      <div class="up-head">
        <span class="spinner" aria-hidden="true"></span>
        <span class="up-title"></span>
        <button type="button" class="up-cancel" onclick="cancel_upload()">Cancel</button>
      </div>
      <div class="up-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><span></span></div>
      <div class="up-detail"><span class="up-bytes"></span><span class="up-rate"></span></div>`;
    document.body.appendChild(box);
  }
  box.querySelector(".up-cancel").disabled = false;
  box.querySelector(".up-cancel").textContent = "Cancel";
  box.classList.remove("is-saving");
  update_upload_progress(state, 0, count, 0, total_bytes, false);
  requestAnimationFrame(() => box.classList.add("is-visible"));
}
function update_upload_progress(state, sent, count, bytes, total_bytes, saving) {
  let box = document.getElementById("upload-progress");
  if (!box || state.cancelled) {
    if (box && state.cancelled) {
      box.querySelector(".up-cancel").disabled = true;
      box.querySelector(".up-cancel").textContent = "Cancelling...";
    }
    return;
  }
  let ratio = total_bytes > 0 ? Math.min(1, bytes / total_bytes) : 1;
  let pct = Math.floor(ratio * 100);
  box.querySelector(".up-title").textContent = count == 1 ? `Uploading 1 file` : `Uploading ${count} files` + (sent > 0 ? ` (${sent} done)` : "");
  box.querySelector(".up-bar > span").style.width = `${ratio * 100}%`;
  box.querySelector(".up-bar").setAttribute("aria-valuenow", pct);
  box.querySelector(".up-bytes").textContent = `${pct}% · ${format_bytes(bytes)} / ${format_bytes(total_bytes)}`;
  let elapsed = (performance.now() - state.started) / 1000;
  let rate = elapsed > 0.5 ? bytes / elapsed : 0;
  let rate_text = "";
  if (saving) {
    rate_text = "Saving on the server...";
  } else if (rate > 0) {
    rate_text = `${format_bytes(rate)}/s · ${format_duration((total_bytes - bytes) / rate)} left`;
  }
  box.classList.toggle("is-saving", saving);
  box.querySelector(".up-rate").textContent = rate_text;
}
function hide_upload_progress() {
  let box = document.getElementById("upload-progress");
  if (box) {
    box.classList.remove("is-visible");
  }
}
// Leaving the page would stop an upload.
window.addEventListener("beforeunload", e => {
  if (upload_state) {
    e.preventDefault();
    e.returnValue = "";
  }
});
// ---- Paste to upload ----
// Pasted files (e.g. a screenshot) are uploaded as a new upload. Screenshots come as
// "image.png"; they get a dated name. Pasted text outside text fields can be
// uploaded as a .txt file.
function paste_stamp() {
  let d = new Date();
  let p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function paste_upload(e) {
  if (embed_mode || document.getElementById("profile-dialog")) {
    return;
  }
  let dt = e.clipboardData;
  if (!dt) {
    return;
  }
  let files = Array.from(dt.files || []);
  let typing = e.target.closest && e.target.closest("input, textarea, [contenteditable]");
  let stamp = paste_stamp();
  if (files.length) {
    e.preventDefault();
    let exts = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "application/pdf": "pdf", "text/plain": "txt" };
    let items = files.map((f, i) => {
      let name = f.name;
      if (!name || /^image\.\w+$/i.test(name)) {
        let ext = exts[f.type] || (name.includes(".") ? name.split(".").pop() : "bin");
        name = `pasted-${stamp}${files.length > 1 ? `-${i + 1}` : ""}.${ext}`;
      }
      return { file: name == f.name ? f : new File([f], name, { type: f.type }), path: name };
    });
    upload_items(items);
  } else if (!typing) {
    let text = dt.getData("text/plain");
    if (text && text.trim()) {
      e.preventDefault();
      let lines = text.split("\n").length;
      if (confirm(`Upload the pasted text (${lines} line${lines == 1 ? "" : "s"}, ${text.length} characters) as a text file?`)) {
        let name = `pasted-${stamp}.txt`;
        upload_items([{ file: new File([text], name, { type: "text/plain" }), path: name }]);
      }
    }
  }
}
// ---- Selection and bulk actions ----
let last_checked = null;
function file_checks() {
  return Array.from(document.querySelectorAll("#body .file-check"));
}
function selected_ids() {
  return file_checks().filter(c => c.checked).map(c => c.value);
}
function update_selection() {
  let checks = file_checks();
  let n = checks.filter(c => c.checked).length;
  checks.forEach(c => c.closest(".file-row").classList.toggle("is-selected", c.checked));
  // A folder's checkbox is checked when all its files are, and "partly" when some are.
  document.querySelectorAll("#body .folder-check").forEach(box => {
    let row = box.closest(".file-row");
    let group = checks.filter(c => in_folder(c.closest(".file-row"), row));
    let k = group.filter(c => c.checked).length;
    box.checked = k > 0 && k == group.length;
    box.indeterminate = k > 0 && k < group.length;
    row.classList.toggle("is-selected", box.checked);
  });
  // A collapsed upload's visible checkbox shows "partly selected" for its hidden files.
  document.querySelectorAll("#body .file-row.code-collapsed.code-first .file-check").forEach(box => {
    let code = box.closest(".file-row").dataset.code;
    let group = checks.filter(c => c.closest(".file-row").dataset.code === code);
    let k = group.filter(c => c.checked).length;
    box.indeterminate = k > 0 && k < group.length;
  });
  let panel = document.querySelector("#body .panel");
  if (panel) {
    panel.classList.toggle("has-selection", n > 0);
    let count = panel.querySelector(".bulk-count");
    if (count) {
      count.textContent = `${n} selected`;
    }
    let all = panel.querySelector(".select-all");
    if (all) {
      // While filtering, "all" means all the files shown.
      let scope = file_filter_terms().length > 0 ? checks.filter(c => !c.closest(".file-row").hidden) : checks;
      let k = scope.filter(c => c.checked).length;
      all.checked = k > 0 && k == scope.length;
      all.indeterminate = n > 0 && !all.checked;
    }
  }
}
// Highlight the files of one upload (same code) and dim the rest.
function code_highlight(el) {
  let panel = document.querySelector("#body .panel");
  if (!panel) {
    return;
  }
  let code = el ? el.closest(".file-row").dataset.code : null;
  panel.classList.toggle("code-preview", code !== null);
  panel.querySelectorAll(".file-row").forEach(row => {
    row.classList.toggle("code-target", code !== null && row.dataset.code === code);
  });
}
// ---- Collapsing uploads ----
// Collapsed uploads are remembered per browser (a convenience only).
let collapsed_codes = new Set();
try {
  collapsed_codes = new Set(JSON.parse(localStorage.getItem("collapsed_codes") || "[]"));
} catch (e) {}
function save_collapsed_codes() {
  try {
    localStorage.setItem("collapsed_codes", JSON.stringify(Array.from(collapsed_codes).slice(-500)));
  } catch (e) {}
}
// Folders (from folder uploads) start closed; the ones opened are remembered per browser.
let expanded_folders = new Set();
try {
  expanded_folders = new Set(JSON.parse(localStorage.getItem("expanded_folders") || "[]"));
} catch (e) {}
function save_expanded_folders() {
  try {
    localStorage.setItem("expanded_folders", JSON.stringify(Array.from(expanded_folders).slice(-2000)));
  } catch (e) {}
}
function folder_key(row) {
  return row.dataset.code + "|" + row.dataset.folder;
}
// Whether row is inside the folder of folder_row (at any depth).
function in_folder(row, folder_row) {
  if (row.dataset.code !== folder_row.dataset.code) {
    return false;
  }
  let dir = row.dataset.dir || "";
  let f = folder_row.dataset.folder;
  return dir === f || dir.startsWith(f + "/");
}
// Show / hide rows for collapsed uploads and closed folders, then redraw the brackets.
function apply_collapsed_codes() {
  let rows = Array.from(document.querySelectorAll("#body .file-row"));
  let closed = {};
  rows.forEach(row => {
    if (row.dataset.folder === undefined) {
      return;
    }
    let open = expanded_folders.has(folder_key(row));
    row.classList.toggle("is-open", open);
    if (!open) {
      (closed[row.dataset.code] = closed[row.dataset.code] || []).push(row.dataset.folder);
    }
  });
  rows.forEach(row => {
    let code = row.dataset.code;
    let collapsed = collapsed_codes.has(code);
    let dir = row.dataset.dir || "";
    let in_closed = dir !== "" && (closed[code] || []).some(f => dir === f || dir.startsWith(f + "/"));
    row.classList.toggle("code-collapsed", collapsed);
    row.hidden = (collapsed && !row.classList.contains("code-first")) || in_closed;
  });
  apply_file_filter(rows);
  update_rails(rows);
}
// ---- Filter by name ----
// Space-separated words, all of which must appear in the file's path (folders
// included, so "thesis" finds everything in thesis/). Case is ignored. While
// filtering, matching files are shown even in closed folders and collapsed uploads.
let file_filter = "";
function file_filter_terms() {
  return file_filter.toLowerCase().split(/\s+/).filter(Boolean);
}
function set_file_filter(value) {
  file_filter = value;
  apply_collapsed_codes();
  update_selection();
}
function file_filter_key(e) {
  if (e.key == "Escape") {
    e.stopPropagation();
    if (e.target.value) {
      e.target.value = "";
      set_file_filter("");
    } else {
      e.target.blur();
    }
  } else if (e.key == "Enter") {
    // Open the only match.
    let shown = Array.from(document.querySelectorAll("#body .file-row[data-name]")).filter(r => !r.hidden);
    if (shown.length == 1) {
      let link = shown[0].querySelector("a.file-name");
      if (link) {
        link.click();
      }
    }
  }
}
function mark_terms(el, terms) {
  if (el.dataset.plain === undefined) {
    el.dataset.plain = el.textContent;
  }
  let text = el.dataset.plain;
  if (terms.length == 0) {
    el.textContent = text;
    return;
  }
  let lower = text.toLowerCase();
  let marked = new Array(text.length).fill(false);
  terms.forEach(t => {
    for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + 1)) {
      marked.fill(true, i, i + t.length);
    }
  });
  let html = "";
  for (let i = 0; i < text.length;) {
    let j = i;
    while (j < text.length && marked[j] == marked[i]) {
      j++;
    }
    let part = escape_text(text.slice(i, j));
    html += marked[i] ? `<mark>${part}</mark>` : part;
    i = j;
  }
  el.innerHTML = html;
}
function escape_text(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function apply_file_filter(rows) {
  let panel = document.querySelector("#body .panel");
  let input = document.getElementById("file-filter");
  if (!panel || !input) {
    return;
  }
  // The list is rebuilt by reloads; keep what was typed.
  if (input.value != file_filter && document.activeElement !== input) {
    input.value = file_filter;
  }
  let terms = file_filter_terms();
  let active = terms.length > 0;
  panel.classList.toggle("is-filtering", active);
  let files = rows.filter(r => r.dataset.name !== undefined);
  let matches = new Set();
  if (active) {
    files.forEach(r => {
      let name = r.dataset.name.toLowerCase();
      if (terms.every(t => name.includes(t))) {
        matches.add(r);
      }
    });
    // Folders on the way to a match are shown (as open).
    let dirs = new Set();
    matches.forEach(r => {
      let parts = (r.dataset.dir || "").split("/").filter(Boolean);
      for (let i = 1; i <= parts.length; i++) {
        dirs.add(r.dataset.code + "|" + parts.slice(0, i).join("/"));
      }
    });
    rows.forEach(r => {
      if (r.dataset.folder !== undefined) {
        let show = dirs.has(r.dataset.code + "|" + r.dataset.folder);
        r.hidden = !show;
        r.classList.toggle("is-open", show);
      } else {
        r.hidden = !matches.has(r);
      }
      r.classList.remove("code-collapsed");
    });
  }
  rows.forEach(r => {
    let label = r.querySelector(".file-name");
    if (label && (active || label.dataset.plain !== undefined)) {
      mark_terms(label, terms);
    }
  });
  let count = panel.querySelector(".file-filter-count");
  if (count) {
    count.textContent = active ? `${matches.size} / ${files.length}` : "";
  }
  let none = panel.querySelector(".filter-empty");
  if (active && matches.size == 0) {
    if (!none) {
      none = document.createElement("p");
      none.className = "filter-empty";
      panel.appendChild(none);
    }
    none.textContent = `No files match "${file_filter.trim()}".`;
  } else if (none) {
    none.remove();
  }
}
// The bracket of an upload runs from its first to its last visible row.
function update_rails(rows) {
  let groups = new Map();
  rows.forEach(row => {
    row.classList.remove("rail-start", "rail-mid", "rail-end", "rail-single");
    if (!groups.has(row.dataset.code)) {
      groups.set(row.dataset.code, []);
    }
    if (!row.hidden) {
      groups.get(row.dataset.code).push(row);
    }
  });
  groups.forEach((visible, code) => {
    if (collapsed_codes.has(code) && visible.length) {
      visible[0].classList.add("rail-start");
      return;
    }
    visible.forEach((row, i) => {
      row.classList.add(visible.length == 1 ? "rail-single" : i == 0 ? "rail-start" : i == visible.length - 1 ? "rail-end" : "rail-mid");
    });
  });
}
// Open or close a folder; with Alt (or Shift) all its subfolders follow.
function toggle_folder(el, e) {
  let row = el.closest(".file-row");
  let open = !expanded_folders.has(folder_key(row));
  let targets = [row];
  if (e && (e.altKey || e.shiftKey)) {
    targets = targets.concat(Array.from(document.querySelectorAll("#body .folder-row")).filter(r => in_folder(r, row)));
  }
  targets.forEach(r => open ? expanded_folders.add(folder_key(r)) : expanded_folders.delete(folder_key(r)));
  save_expanded_folders();
  apply_collapsed_codes();
}
// A folder's checkbox selects every file in it, including files in closed subfolders.
// As the first row of a collapsed upload it stands for the whole upload.
function folder_check_click(e, box) {
  let row = box.closest(".file-row");
  let whole = row.classList.contains("code-collapsed");
  file_checks().forEach(c => {
    let r = c.closest(".file-row");
    if ((whole ? r.dataset.code === row.dataset.code : in_folder(r, row)) && (file_filter_terms().length == 0 || !r.hidden)) {
      c.checked = box.checked;
    }
  });
  last_checked = null;
  update_selection();
}
function toggle_code(button) {
  let code = button.closest(".file-row").dataset.code;
  if (collapsed_codes.has(code)) {
    collapsed_codes.delete(code);
  } else {
    collapsed_codes.add(code);
  }
  save_collapsed_codes();
  apply_collapsed_codes();
}
// Clicking an upload date selects all files of that upload, or clears them if all are selected.
function select_code(el) {
  let code = el.closest(".file-row").dataset.code;
  let checks = file_checks().filter(c => c.closest(".file-row").dataset.code === code);
  let select = !checks.every(c => c.checked);
  checks.forEach(c => c.checked = select);
  update_selection();
}
function select_all(box) {
  // While filtering, only the files shown.
  let filtering = file_filter_terms().length > 0;
  file_checks().forEach(c => {
    if (!filtering || !c.closest(".file-row").hidden) {
      c.checked = box.checked;
    }
  });
  update_selection();
}
// Shift+click selects the range from the previously clicked checkbox.
function file_check_click(e, box) {
  let checks = file_checks();
  let targets = [box];
  if (e.shiftKey && last_checked && last_checked !== box) {
    let a = checks.indexOf(last_checked);
    let b = checks.indexOf(box);
    if (a >= 0 && b >= 0) {
      targets = checks.slice(Math.min(a, b), Math.max(a, b) + 1).filter(c => !c.closest(".file-row").hidden);
    }
  }
  // A collapsed upload shows only its first row; checking that row stands for the
  // whole upload, so its hidden files follow.
  let codes = new Set(targets.map(c => c.closest(".file-row")).filter(r => r.classList.contains("code-collapsed")).map(r => r.dataset.code));
  checks.forEach(c => {
    if (targets.includes(c) || codes.has(c.closest(".file-row").dataset.code)) {
      c.checked = box.checked;
    }
  });
  last_checked = box;
  update_selection();
}
function files_action(action, ids) {
  if (ids.length == 0) {
    return;
  }
  if (action == "files-purge") {
    if (!confirm(`Delete ${ids.length} file(s) permanently? This cannot be undone.`)) {
      return;
    }
  }
  ajax_post_action({ [action]: ids.join(",") }, action == "files-pack" ? "Packing..." : null);
}
function bulk_action(action) {
  files_action(action, selected_ids());
}
function change_user_name() {
  open_profile();
}
function login() {
  location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
}
function logout() {
  document.body.appendChild(user_form = create_form());
  user_form.action = "/logout";
  return user_form.submit();
}
function print_img(img_url) {
  reload_clear();
  if (img_url) {
    let original_image = new Image();
    original_image.onload = function() {
      let print_area_dom = document.createElement("div");
      let num_split_y = parseInt(prompt("Input a number of y-axis split"));
      let num_split_x = parseInt(prompt("Input a number of x-axis split"));
      let size_split_y = parseInt(original_image.height / num_split_y);
      let size_split_x = parseInt(original_image.width / num_split_x);
      for (let a = 0; a < num_split_y; a++) {
        for (let b = 0; b < num_split_x; b++) {
          let canvas_split_dom = document.createElement("canvas");
          canvas_split_dom.width = size_split_x;
          canvas_split_dom.height = size_split_y;
          canvas_split_dom.style = "display: block;";
          let canvas_split_context = canvas_split_dom.getContext('2d');
          canvas_split_context.drawImage(original_image, size_split_x * b, size_split_y * a, size_split_x, size_split_y, 0, 0, size_split_x, size_split_y);
          print_area_dom.appendChild(canvas_split_dom);
        }
      }
      document.body.innerHTML = "";
      document.body.appendChild(print_area_dom);
      window.print();
      if (confirm("Did the print complete successfully?")) {
        location.href += "";
      } else {
        original_image.src = img_url;
      }
    }
    original_image.src = img_url;
  }
}
// ---- Profile dialog: user name, birthday and favorite ----
// profile (set by the server): { name, unset, birthday: "yyyy-mm-dd" or "", favorite, names, locked,
//   signed_in, email, protected (names with a password: switching to them asks for it), apply_url,
//   simple (no mail on the server: any name can be entered, a new one makes the user) }
let profile = { name: "", unset: true, birthday: "", favorite: "", names: [], locked: false, signed_in: false, email: "", protected: [], apply_url: "", simple: false };
function decode_html(s) {
  let t = document.createElement("textarea");
  t.innerHTML = s || "";
  return t.value;
}
function pad_date(date) {
  let p = String(date || "").split("-").map(n => parseInt(n, 10));
  if (p.length != 3 || p.some(n => !(n > 0))) {
    return "";
  }
  return `${String(p[0]).padStart(4, "0")}-${String(p[1]).padStart(2, "0")}-${String(p[2]).padStart(2, "0")}`;
}
// opts.mode: "profile" (this browser's name and the birthday of that name) or
// "birthday" (a birthday record of anyone, from the Birthdays page).
// opts.auto: opened by the page itself; "Later" then keeps it closed for this session.
function open_profile(opts={}) {
  let mode = opts.mode || "profile";
  let auto_key = `profile_later:${profile.unset ? "name" : opts.focus == "email" ? "email" : "birthday"}`;
  if (opts.auto) {
    try {
      if (sessionStorage.getItem(auto_key)) {
        return;
      }
    } catch (e) {}
  }
  close_profile();
  let first = mode == "profile" && profile.unset;
  let name = mode == "profile" ? profile.name : (opts.name || "");
  let birthday = mode == "profile" ? profile.birthday : pad_date(opts.date);
  let favorite = mode == "profile" ? profile.favorite : (opts.favorite || "");
  let title, lead;
  if (first) {
    title = "はじめまして！";
    lead = profile.simple
      ? "このブラウザで使う名前を入力してください。名前はアップロードしたファイルのタグにもなります。"
      : "このブラウザで使うユーザを選んでください。名前はアップロードしたファイルのタグにもなります。" + (profile.apply_url ? "アカウントがない場合は申請してください。" : "アカウントがない場合は管理者に作成を依頼してください。");
  } else if (mode == "profile") {
    title = "プロフィール";
    lead = profile.locked ? "誕生日と好きなものを編集します。名前は管理者が変更できます。" : "名前を変えると、このブラウザだけがそのユーザに切り替わります。ほかのブラウザはそのままです。";
    if (opts.focus == "email") {
      lead = "パスワードを忘れたときの再設定に使うメールアドレスを登録してください。";
    }
  } else if (name) {
    title = `${name} さんの誕生日`;
    lead = "誕生日と好きなものを編集します。";
  } else {
    title = "誕生日を追加";
    lead = "誕生日の当日には、みんなの画面でお祝いします。";
  }
  let dialog = document.createElement("div");
  dialog.id = "profile-dialog";
  dialog.innerHTML = `
    <form class="profile-card" role="dialog" aria-modal="true" aria-labelledby="profile-title" novalidate>
      <div class="profile-hero">
        <div class="profile-avatar" aria-hidden="true"></div>
        <div>
          <h2 id="profile-title"></h2>
          <p class="profile-lead"></p>
        </div>
      </div>
      <label class="profile-field">
        <span class="profile-label">名前 <em>必須</em></span>
        <input name="name" type="text" maxlength="64" autocomplete="nickname" list="profile-names" placeholder="例: sato" required>
        <datalist id="profile-names"></datalist>
        <span class="profile-hint">登録済みのユーザから選びます。切り替えるにはそのユーザのパスワードが必要です。</span>
      </label>
      <label class="profile-field profile-email">
        <span class="profile-label">メールアドレス <em>必須</em></span>
        <input name="email" type="email" maxlength="254" autocomplete="email" placeholder="例: sato@example.com">
        <span class="profile-hint">パスワードの再設定に使います。</span>
      </label>
      <label class="profile-field">
        <span class="profile-label">誕生日</span>
        <input name="birthday" type="date" min="1901-01-01" max="2100-12-31">
      </label>
      <label class="profile-field">
        <span class="profile-label">好きなもの</span>
        <input name="favorite" type="text" maxlength="100" placeholder="例: コーヒー、猫、ラーメン">
      </label>
      <p class="profile-error" role="alert"></p>
      <p class="profile-links"></p>
      <div class="profile-actions">
        <button type="button" class="btn profile-later"></button>
        <button type="submit" class="btn btn-primary">保存</button>
      </div>
    </form>`;
  let form = dialog.querySelector("form");
  let f = form.elements;
  dialog.querySelector("#profile-title").textContent = title;
  dialog.querySelector(".profile-lead").textContent = lead;
  dialog.querySelector(".profile-later").textContent = opts.auto ? "あとで" : "キャンセル";
  if (profile.simple && dialog.querySelector(".profile-hint")) {
    dialog.querySelector(".profile-hint").textContent = "新しい名前を入力するとユーザが作られます。既存の名前を選ぶとそのユーザに切り替わります。";
  }
  let list = dialog.querySelector("datalist");
  (mode == "profile" ? profile.names : []).forEach(n => {
    let o = document.createElement("option");
    o.value = n;
    list.appendChild(o);
  });
  f.name.value = name;
  f.birthday.value = birthday;
  f.favorite.value = favorite;
  let with_email = mode == "profile" && profile.signed_in;
  // (display, not hidden: .profile-field sets its own display)
  dialog.querySelector(".profile-email").style.display = with_email ? "" : "none";
  f.email.value = profile.email || "";
  // Links under the form: sign in, apply for an account.
  let links = dialog.querySelector(".profile-links");
  let add_link = (href, text) => {
    let a = document.createElement("a");
    a.href = href;
    a.textContent = text;
    if (links.childNodes.length) links.append(" · ");
    links.appendChild(a);
  };
  if (mode == "profile" && !profile.locked && !profile.signed_in && !profile.simple) {
    add_link("/login?next=" + encodeURIComponent(location.pathname + location.search), "パスワードでログイン");
    if (profile.apply_url) add_link(profile.apply_url, "アカウントを申請");
  }
  // Password login mode: the name is the account's (renamed on the admin page).
  if ((mode == "birthday" && name) || (mode == "profile" && profile.locked)) {
    f.name.readOnly = true;
    dialog.querySelector(".profile-label em").remove();
  }
  if (mode == "birthday" || profile.locked) {
    dialog.querySelector(".profile-hint").remove();
    f.name.removeAttribute("list");
  }
  let avatar = dialog.querySelector(".profile-avatar");
  let update_avatar = () => {
    let n = f.name.value.trim();
    avatar.textContent = n ? Array.from(n)[0].toUpperCase() : "?";
  };
  // Switching to another existing name logs in as that user: their birthday and
  // favorite are theirs, so the fields are locked and nothing is sent for them.
  let norm = n => n.trim().replace(/ /g, "_");
  let existing = new Set(profile.names.map(norm));
  let switching = () => mode == "profile" && norm(f.name.value) != norm(profile.name) && existing.has(norm(f.name.value));
  // Switching needs the password of that user: whoever takes the name must be able to
  // sign in as them. Users without a password cannot be switched to.
  let has_password = n => (profile.protected || []).map(norm).includes(norm(n));
  let switch_note = document.createElement("p");
  switch_note.className = "profile-switch";
  switch_note.hidden = true;
  f.birthday.closest(".profile-field").before(switch_note);
  let pw_field = document.createElement("label");
  pw_field.className = "profile-field profile-password";
  pw_field.innerHTML = `<span class="profile-label"></span><input name="user_password" type="password" autocomplete="current-password">`;
  pw_field.style.display = "none";
  switch_note.after(pw_field);
  let update_switch = () => {
    let on = switching();
    let target = norm(f.name.value);
    pw_field.style.display = on && has_password(target) ? "" : "none";
    pw_field.querySelector(".profile-label").textContent = `${target} のパスワード`;
    if (!on) {
      f.user_password.value = "";
    }
    f.birthday.disabled = f.favorite.disabled = on;
    f.birthday.value = on ? "" : (f.birthday.dataset.keep ?? f.birthday.value);
    f.favorite.value = on ? "" : (f.favorite.dataset.keep ?? f.favorite.value);
    if (!on) {
      delete f.birthday.dataset.keep;
      delete f.favorite.dataset.keep;
    }
    switch_note.hidden = !on;
    if (on && profile.simple) {
      switch_note.textContent = `既存のユーザ「${target}」に切り替えます。誕生日と好きなものは ${target} さんの登録内容がそのまま使われます。`;
    } else if (on && has_password(target)) {
      switch_note.textContent = `既存のユーザ「${target}」に切り替えます。本人であることを確かめるため、${target} のパスワードを入力してください。誕生日と好きなものは ${target} さんの登録内容がそのまま使われます。`;
    } else if (on) {
      switch_note.textContent = `ユーザ「${target}」にはパスワードが設定されていないため、本人か確認できず切り替えられません。管理者にパスワード設定メールの送信を依頼してください。`;
    } else {
      switch_note.textContent = "";
    }
  };
  // Keep what was typed, to bring it back when the name is changed back.
  f.name.addEventListener("input", () => {
    if (switching() && !f.birthday.disabled) {
      f.birthday.dataset.keep = f.birthday.value;
      f.favorite.dataset.keep = f.favorite.value;
    }
    update_avatar();
    update_switch();
  });
  update_avatar();
  update_switch();

  let later = () => {
    if (opts.auto) {
      try { sessionStorage.setItem(auto_key, "1"); } catch (e) {}
    }
    close_profile();
  };
  dialog.querySelector(".profile-later").onclick = later;
  dialog.addEventListener("mousedown", e => {
    if (e.target == dialog) {
      later();
    }
  });
  dialog.addEventListener("keydown", e => {
    if (e.key == "Escape") {
      later();
    }
  });
  form.addEventListener("submit", e => {
    e.preventDefault();
    let error = dialog.querySelector(".profile-error");
    let n = f.name.value.trim();
    if (!n) {
      error.textContent = "名前を入力してください。";
      f.name.focus();
      return;
    }
    if (mode == "profile" && !profile.locked && !profile.simple && !profile.names.map(norm).includes(norm(n))) {
      error.textContent = `ユーザ「${norm(n)}」は登録されていません。` + (profile.apply_url ? "下の「アカウントを申請」から申請してください。" : "管理者にアカウントの作成を依頼してください。");
      f.name.focus();
      return;
    }
    if (switching() && !profile.simple) {
      if (!has_password(n)) {
        error.textContent = `ユーザ「${norm(n)}」はパスワード未設定のため切り替えられません。`;
        f.name.focus();
        return;
      }
      if (!f.user_password.value) {
        error.textContent = `${norm(n)} のパスワードを入力してください。`;
        f.user_password.focus();
        return;
      }
    }
    let email = f.email.value.trim();
    if (with_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      error.textContent = "メールアドレスを正しく入力してください。";
      f.email.focus();
      return;
    }
    let date = f.birthday.value;
    if (!date && f.favorite.value.trim()) {
      error.textContent = "好きなものを保存するには、誕生日も入力してください。";
      f.birthday.focus();
      return;
    }
    let post = create_form();
    if (mode == "profile") {
      post.appendChild(create_form_input("user-name", n));
      if (switching()) {
        post.appendChild(create_form_input("user-password", f.user_password.value));
      }
      if (with_email && !switching()) {
        post.appendChild(create_form_input("user-email", email));
      }
    }
    if (date && !switching()) {
      let [y, m, d] = date.split("-").map(v => parseInt(v, 10));
      post.appendChild(create_form_input("birthday-name", n));
      post.appendChild(create_form_input("birthday-year", y));
      post.appendChild(create_form_input("birthday-month", m));
      post.appendChild(create_form_input("birthday-day", d));
      post.appendChild(create_form_input("birthday-favorite", f.favorite.value.trim()));
    }
    document.body.appendChild(post);
    post.submit();
  });
  document.body.appendChild(dialog);
  requestAnimationFrame(() => requestAnimationFrame(() => dialog.classList.add("is-visible")));
  let focus = opts.focus == "email" && with_email ? f.email : opts.focus == "birthday" ? f.birthday : (f.name.readOnly ? f.birthday : f.name);
  focus.focus({ preventScroll: true });
}
function close_profile() {
  let dialog = document.getElementById("profile-dialog");
  if (dialog) {
    dialog.remove();
  }
}
// From the Birthdays page. The arguments come HTML-escaped from the list.
function birthday_edit(name, date, favorite, remove=false) {
  name = decode_html(name);
  if (remove) {
    if (confirm(`本当に【${name}】さんの誕生日データを削除しますか？`)) {
      let post = create_form();
      post.appendChild(create_form_input("birthday-name", name));
      ["year", "month", "day"].forEach(k => post.appendChild(create_form_input(`birthday-${k}`, 0)));
      post.appendChild(create_form_input("birthday-favorite", ""));
      document.body.appendChild(post);
      post.submit();
    }
    return;
  }
  open_profile({ mode: "birthday", name: name, date: date, favorite: decode_html(favorite) });
}
// ---- Move files to another tag by drag and drop ----
const MOVE_TYPE = "application/x-file-uploader-ids";
function setup_move_drag() {
  document.addEventListener("dragstart", function(e) {
    let row = e.target.closest ? e.target.closest("#body .file-row[draggable]") : null;
    if (!row) {
      return;
    }
    // A selected row drags the whole selection; otherwise just that row.
    let box = row.querySelector(".file-check, .folder-check");
    let own = row.dataset.ids ? row.dataset.ids.split(",") : [row.dataset.id];
    let ids = box && box.checked ? selected_ids() : own;
    e.dataTransfer.setData(MOVE_TYPE, ids.join(","));
    e.dataTransfer.effectAllowed = "move";
    let ghost = document.getElementById("drag-ghost");
    let label = row.querySelector(".file-name").textContent;
    ghost.textContent = ids === own && row.dataset.ids ? `${label} (${ids.length} files)` : ids.length == 1 ? label : `${ids.length} files`;
    e.dataTransfer.setDragImage(ghost, -12, -12);
    hide_preview();
    reload_clear();
    setTimeout(() => document.body.classList.add("moving-files"), 0);
  });
  document.addEventListener("dragend", function() {
    document.body.classList.remove("moving-files");
    document.querySelectorAll(".drop-over").forEach(el => el.classList.remove("drop-over"));
    setup_next_reload();
  });
  let target_of = e => (e.target.closest ? e.target.closest("#side-bar .drop-tag") : null);
  document.addEventListener("dragover", function(e) {
    if (!Array.from(e.dataTransfer.types).includes(MOVE_TYPE)) {
      return;
    }
    let target = target_of(e);
    document.querySelectorAll(".drop-over").forEach(el => { if (el !== target) el.classList.remove("drop-over"); });
    if (target) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      target.classList.add("drop-over");
    }
  });
  document.addEventListener("drop", function(e) {
    let target = target_of(e);
    if (!target || !Array.from(e.dataTransfer.types).includes(MOVE_TYPE)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    target.classList.remove("drop-over");
    let ids = e.dataTransfer.getData(MOVE_TYPE);
    let tag = target.dataset.dropTag;
    if (target.dataset.dropNewTag) {
      tag = prompt("Move to a new tag");
      if (!tag) {
        return;
      }
    } else if (target.dataset.removable == "0") {
      if (!confirm(`You cannot remove files in "${tag}" after moving them there. Would you still like to continue?`)) {
        return;
      }
    }
    ajax_post_action({ "files-move": ids, "move-tag": tag });
  }, true);
}

// ---- Messages get out of the way ----

function setup_info_dodge() {
  let info = document.getElementById("info");
  if (!info || embed_mode) {
    return;
  }
  // The messages sit at the bottom right and keep out of the mouse's way, from one corner
  // of the page to another (the left ones just right of the side bar, the top ones under
  // the tool bar). Which one depends on how the mouse comes: from the side, they go up or
  // down; from above or below, they go across; the far corner when the mouse is in the
  // way of that one too. They return home 2 s after the mouse has left their way. Holding
  // Shift stops them, so they can be clicked.
  //
  // Touch screens: the messages do not run away (a finger has no hover); a swipe moves
  // them anywhere on the screen, and a tap acts as a click (opens the URL of a message).
  const MARGIN = 48;
  const HOME = { right: true, bottom: true };
  let corner = HOME;
  let back_timer = null;
  let frame = null;
  let last = null;
  let prev = null;
  let velocity = [0, 0];
  let same = (p, q) => p.right == q.right && p.bottom == q.bottom;
  // How far a corner is from home; offsetLeft / offsetTop are the place before the
  // transform, also in the middle of the animation.
  let offset_of = c => {
    let body = document.getElementById("body");
    let bar = document.getElementById("top-bar");
    let left = (body ? body.getBoundingClientRect().left : 0) + 20;
    let top = (bar ? bar.getBoundingClientRect().bottom : 0) + 12;
    return [
      c.right ? 0 : Math.min(0, left - info.offsetLeft),
      c.bottom ? 0 : Math.min(0, top - info.offsetTop),
    ];
  };
  // Is (x, y) near the messages when they are in corner c?
  let near = (x, y, c) => {
    let w = info.offsetWidth, h = info.offsetHeight;
    let [dx, dy] = offset_of(c);
    let left = info.offsetLeft + dx, top = info.offsetTop + dy;
    return h > 0 && x > left - MARGIN && x < left + w + MARGIN && y > top - MARGIN && y < top + h + MARGIN;
  };
  let place = () => {
    let [dx, dy] = offset_of(corner);
    info.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : "";
  };
  let go = c => {
    corner = c;
    place();
  };
  let check = () => {
    if (!last || last[2]) {
      return;
    }
    let [x, y] = last;
    if (near(x, y, corner)) {
      // Coming from the side (moving mostly across): up or down; else across.
      let sideways = Math.abs(velocity[0]) >= Math.abs(velocity[1]);
      let vertical = { right: corner.right, bottom: !corner.bottom };
      let across = { right: !corner.right, bottom: corner.bottom };
      let far = { right: !corner.right, bottom: !corner.bottom };
      let to = (sideways ? [vertical, across, far] : [across, vertical, far]).find(c => !near(x, y, c));
      if (to) {
        go(to);
      }
    }
    clearTimeout(back_timer);
    back_timer = null;
    if (!same(corner, HOME) && !near(x, y, HOME)) {
      back_timer = setTimeout(() => {
        if (!last || !(last[2] || near(last[0], last[1], HOME))) {
          go(HOME);
        }
      }, 2000);
    }
  };
  document.addEventListener("pointermove", e => {
    if (e.pointerType && e.pointerType != "mouse") {
      return;
    }
    last = [e.clientX, e.clientY, e.shiftKey];
    // Which way the mouse goes, smoothed over the last moves.
    if (prev) {
      velocity = [velocity[0] * 0.6 + (e.clientX - prev[0]) * 0.4, velocity[1] * 0.6 + (e.clientY - prev[1]) * 0.4];
    }
    prev = [e.clientX, e.clientY];
    if (frame) {
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = null;
      check();
    });
  });
  document.addEventListener("mouseleave", () => {
    clearTimeout(back_timer);
    last = null;
    prev = null;
    go(HOME);
  });
  // Releasing Shift with the mouse over them: out of the way again.
  document.addEventListener("keyup", e => {
    if (e.key == "Shift" && last) {
      last[2] = false;
      check();
    }
  });
  window.addEventListener("resize", place);
  // Messages added or removed change the size: move again if the mouse is now in the way.
  new MutationObserver(() => {
    place();
    check();
  }).observe(info, { childList: true, subtree: true });

  // Shift + click on a message must not select the text of the page up to it.
  info.addEventListener("mousedown", e => {
    if (e.shiftKey) e.preventDefault();
  });

  // Touch: a swipe moves the messages (kept on the screen); a tap is a click.
  let drag = null;
  let offset = [0, 0];
  let dragged_at = 0;
  let clamp = (x, y) => {
    let r = info.getBoundingClientRect();
    let left = r.left - offset[0], top = r.top - offset[1];
    let w = r.width, h = r.height;
    return [
      Math.min(Math.max(x, 8 - left), window.innerWidth - 8 - left - w),
      Math.min(Math.max(y, 8 - top), window.innerHeight - 8 - top - h),
    ];
  };
  info.addEventListener("pointerdown", e => {
    if (e.pointerType == "mouse") return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: offset[0], oy: offset[1], moved: false };
  });
  info.addEventListener("pointermove", e => {
    if (!drag || e.pointerId != drag.id) return;
    let dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 10) return;
      drag.moved = true;
      try { info.setPointerCapture(e.pointerId); } catch (err) {}
      info.classList.add("is-dragging");
    }
    offset = clamp(drag.ox + dx, drag.oy + dy);
    info.style.translate = `${offset[0]}px ${offset[1]}px`;
  });
  let drag_end = e => {
    if (!drag || e.pointerId != drag.id) return;
    if (drag.moved) dragged_at = Date.now();
    info.classList.remove("is-dragging");
    drag = null;
  };
  info.addEventListener("pointerup", drag_end);
  info.addEventListener("pointercancel", drag_end);
  // The click that ends a swipe is not a tap. While a server message with a URL is
  // shown, a click anywhere on the messages ("Welcome ..." too, and between them) opens
  // the URL in a new tab instead of hiding a message.
  info.addEventListener("click", e => {
    if (Date.now() - dragged_at < 400) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    let li = info.querySelector("li.server-msg");
    let url = li ? li.dataset.url : "";
    if (url) {
      e.stopPropagation();
      // On the link itself the browser opens it.
      if (!e.target.closest("a")) window.open(url, "_blank", "noopener");
    }
  }, true);
  window.addEventListener("resize", () => {
    if (offset[0] || offset[1]) {
      offset = clamp(offset[0], offset[1]);
      info.style.translate = `${offset[0]}px ${offset[1]}px`;
    }
  });
}

// ---- Image preview on hover ----
let preview_timer = null;
let preview_target = null;
function place_preview(x, y) {
  let box = document.getElementById("preview");
  let w = box.offsetWidth, h = box.offsetHeight, gap = 18;
  let left = x + gap + w > window.innerWidth - 8 ? x - gap - w : x + gap;
  let top = Math.min(Math.max(8, y - h / 2), window.innerHeight - h - 8);
  box.style.left = Math.max(8, left) + "px";
  box.style.top = top + "px";
}
function show_preview(target, x, y) {
  let box = document.getElementById("preview");
  let img = box.querySelector("img");
  box.querySelector("span").textContent = "Loading...";
  box.classList.add("is-loading", "is-visible");
  img.onload = function() {
    if (preview_target !== target) {
      return;
    }
    box.classList.remove("is-loading");
    box.querySelector("span").textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
    place_preview(x, y);
  };
  img.onerror = function() {
    box.querySelector("span").textContent = "Preview unavailable";
    box.classList.remove("is-loading");
  };
  img.src = target.dataset.preview;
  place_preview(x, y);
}
function hide_preview() {
  clearTimeout(preview_timer);
  preview_target = null;
  let box = document.getElementById("preview");
  box.classList.remove("is-visible");
  box.querySelector("img").removeAttribute("src");
}
function setup_preview() {
  let last_x = 0, last_y = 0;
  document.addEventListener("mouseover", function(e) {
    let target = e.target.closest ? e.target.closest("[data-preview]") : null;
    if (target === preview_target) {
      return;
    }
    hide_preview();
    if (target) {
      preview_target = target;
      preview_timer = setTimeout(() => show_preview(target, last_x, last_y), 200);
    }
  });
  document.addEventListener("mousemove", function(e) {
    last_x = e.clientX;
    last_y = e.clientY;
    if (preview_target && document.getElementById("preview").classList.contains("is-visible")) {
      place_preview(last_x, last_y);
    }
  });
  document.getElementById("body").addEventListener("scroll", hide_preview);
}

window.addEventListener("load", function() {
  setup_preview();
  setup_info_dodge();
  setup_move_drag();
  apply_collapsed_codes();
  // Only one convert menu open at a time; clicking elsewhere closes it.
  document.addEventListener("click", function(e) {
    document.querySelectorAll("#body details.menu[open]").forEach(menu => {
      if (!menu.contains(e.target)) {
        menu.open = false;
      }
    });
  });
  // Keep an opened convert menu inside the viewport (narrow screens).
  document.addEventListener("toggle", function(e) {
    let menu = e.target;
    if (!(menu instanceof HTMLDetailsElement) || !menu.open) {
      return;
    }
    let list = menu.querySelector(".menu-list");
    if (!list) {
      return;
    }
    list.style.right = "";
    let rect = list.getBoundingClientRect();
    if (rect.left < 8) {
      list.style.right = `${rect.left - 8}px`;
    }
  }, true);
  document.addEventListener("paste", paste_upload);
  document.addEventListener("keydown", function(e) {
    // "/" jumps to the filter, unless typing somewhere.
    let typing = e.target.closest && e.target.closest("input, textarea, select, [contenteditable]");
    let filter = document.getElementById("file-filter");
    if (filter && !typing && e.key == "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      filter.focus();
      filter.select();
      return;
    }
    if (e.key == "Escape") {
      close_error_popup();
      document.querySelectorAll("#body details.menu[open]").forEach(menu => menu.open = false);
    }
  });
  document.getElementById("file-uploader-selector").addEventListener("click", reload_clear);
  document.getElementById("file-uploader-selector").addEventListener("change", file_send);
  document.getElementById("file-uploader-screen-selector").addEventListener("change", file_send);
  let folder_selector = document.getElementById("folder-uploader-selector");
  if (folder_selector) {
    folder_selector.addEventListener("click", reload_clear);
    folder_selector.addEventListener("change", file_send);
  }
});

// ---- background jobs: saving from a URL, video conversion (server/jobs.js) ----
// The server runs them; this page polls their state and draws a progress bar per job:
// one segment per phase (fetch → download → encode → save), sized by how long the phase
// usually takes, with the time left, the speed and, for long encodings, the position in
// the video. The jobs go on when the page is closed; their state is there on return.
const JOB_PHASES = { fetch: "情報を取得", download: "ダウンロード", encode: "変換", render: "画像に変換", ocr: "文字認識", finish: "保存" };
const JOB_KINDS = { "url-video": "動画を保存", "url-image": "画像を保存", "video": "MP4 (H.265) に変換", "slideshow": "スライドショーを作成", "pdf-ocr": "文字認識 (OCR)" };
const JOB_NOUNS = { "url-video": "動画の保存", "url-image": "画像の保存", "video": "MP4 への変換", "slideshow": "スライドショーの作成", "pdf-ocr": "文字認識" };
let jobs_timer = null;
let jobs_known = new Map();   // id -> last status (to notice when one ends)
let jobs_base_title = null;

function jobs_url(suffix = "") {
  return "/file-uploader/jobs" + suffix + "?api=1";
}
function fmt_clock(sec) {
  if (!(sec >= 0)) return "";
  sec = Math.round(sec);
  let h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
}
function fmt_span(sec) {
  if (!(sec >= 0)) return "";
  sec = Math.round(sec);
  if (sec < 60) return sec + "秒";
  let h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60;
  if (h) return h + "時間" + (m ? m + "分" : "");
  return m + "分" + (sec % 60 && m < 10 ? (sec % 60) + "秒" : "");
}
function fmt_eta(sec) {
  if (!(sec >= 0) || !isFinite(sec)) return "";
  if (sec < 5) return "まもなく完了";
  // Rounded more coarsely when far, so that it does not jump about.
  if (sec > 600) sec = Math.round(sec / 60) * 60;
  return "残り約 " + fmt_span(sec);
}
function fmt_size(bytes) {
  if (!(bytes > 0)) return "";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

function jobs_start() {
  if (embed_mode) return;
  jobs_poll();
}
function jobs_schedule(ms) {
  clearTimeout(jobs_timer);
  jobs_timer = ms ? setTimeout(jobs_poll, ms) : null;
}
function jobs_poll() {
  fetch(jobs_url(), { credentials: "same-origin", headers: { "Accept": "application/json" } })
  .then(r => (r.ok ? r.json() : null))
  .then(data => {
    if (!data) return jobs_schedule(30000);
    window.job_tools = data.tools;
    jobs_render(data.jobs);
    let active = data.jobs.filter(j => j.status == "running" || j.status == "queued");
    // Often while something runs (the bar moves smoothly between polls anyway).
    jobs_schedule(active.some(j => j.status == "running") ? 1000 : active.length ? 3000 : 0);
  })
  .catch(() => jobs_schedule(10000));
}

function jobs_panel() {
  let panel = document.getElementById("jobs-panel");
  if (panel) return panel;
  panel = document.createElement("section");
  panel.id = "jobs-panel";
  panel.innerHTML = `
    <header class="jobs-head">
      <span class="jobs-title"></span>
      <button type="button" class="jobs-toggle" title="小さくする / 広げる" aria-label="小さくする / 広げる"></button>
    </header>
    <div class="jobs-list"></div>`;
  panel.querySelector(".jobs-head").onclick = () => {
    panel.classList.toggle("is-collapsed");
    try { localStorage.setItem("jobs_collapsed", panel.classList.contains("is-collapsed") ? "1" : ""); } catch (e) {}
    jobs_layout();
  };
  try { if (localStorage.getItem("jobs_collapsed")) panel.classList.add("is-collapsed"); } catch (e) {}
  document.body.appendChild(panel);
  return panel;
}
// Keep the messages (#info) above the panel.
function jobs_layout() {
  let panel = document.getElementById("jobs-panel");
  let h = panel && panel.classList.contains("is-visible") ? panel.offsetHeight + 12 : 0;
  document.documentElement.style.setProperty("--jobs-h", h + "px");
}

function jobs_render(jobs) {
  let panel = jobs_panel();
  let list = panel.querySelector(".jobs-list");
  let seen = new Set();
  for (let job of jobs) {
    seen.add(String(job.id));
    let card = list.querySelector(`.job[data-id="${job.id}"]`);
    if (!card) {
      card = job_card(job);
      // Newest first.
      list.prepend(card);
    }
    job_update(card, job);
    let before = jobs_known.get(job.id);
    if (before && before != job.status && (job.status == "done" || job.status == "failed")) {
      job_finished(job);
    }
    jobs_known.set(job.id, job.status);
  }
  for (let card of list.querySelectorAll(".job")) {
    if (!seen.has(card.dataset.id)) card.remove();
  }
  let active = jobs.filter(j => j.status == "running" || j.status == "queued");
  panel.classList.toggle("is-visible", jobs.length > 0);
  panel.querySelector(".jobs-title").textContent = active.length
    ? `処理中のジョブ ${active.length} 件` : "ジョブ";
  // The progress in the tab title, so that it shows from another tab.
  if (jobs_base_title === null) jobs_base_title = document.title;
  let running = jobs.find(j => j.status == "running");
  document.title = running ? `${Math.floor(running.progress * 100)}% · ${jobs_base_title}` : jobs_base_title;
  jobs_layout();
}

function job_card(job) {
  let card = document.createElement("article");
  card.className = "job";
  card.dataset.id = job.id;
  card.innerHTML = `
    <div class="job-top">
      <div class="job-names">
        <span class="job-kind"></span>
        <span class="job-name"></span>
      </div>
      <span class="job-percent"></span>
    </div>
    <ol class="job-steps"></ol>
    <div class="job-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"></div>
    <div class="job-info">
      <span class="job-status"></span>
      <span class="job-actions"></span>
    </div>`;
  let steps = card.querySelector(".job-steps");
  let bar = card.querySelector(".job-bar");
  for (let p of job.phases) {
    let li = document.createElement("li");
    li.dataset.phase = p.id;
    li.textContent = JOB_PHASES[p.id] || p.id;
    steps.appendChild(li);
    let seg = document.createElement("div");
    seg.className = "job-seg";
    seg.dataset.phase = p.id;
    // Each phase gets a part of the bar by how long it usually takes (at least a sliver).
    seg.style.flexGrow = Math.max(p.weight, 0.04);
    seg.innerHTML = `<div class="job-fill"></div>`;
    bar.appendChild(seg);
  }
  return card;
}

function job_update(card, job) {
  let s = job.state || {};
  let order = job.phases.map(p => p.id);
  let current = job.status == "done" ? order.length : order.indexOf(s.phase);
  card.dataset.status = job.status;
  card.querySelector(".job-kind").textContent = JOB_KINDS[job.kind] || job.kind;
  let name = card.querySelector(".job-name");
  name.textContent = job.title || job.source;
  name.title = job.source;
  let pct = Math.floor((job.progress || 0) * 100);
  card.querySelector(".job-percent").textContent = job.status == "running" || job.status == "done" ? pct + "%" : "";
  card.querySelector(".job-bar").setAttribute("aria-valuenow", pct);

  // How far each phase is; the current one may not know (indeterminate stripes).
  let known_progress = s.phase == "download" ? !!(s.dl && s.dl.total)
    : s.phase == "encode" ? s.phase_progress > 0 || !!s.duration
    : s.phase == "render" || s.phase == "ocr" ? !!s.pages
    : false;
  for (let [i, id] of order.entries()) {
    let seg = card.querySelector(`.job-seg[data-phase="${id}"]`);
    let step = card.querySelector(`.job-steps li[data-phase="${id}"]`);
    let fill = seg.querySelector(".job-fill");
    let state = job.status == "queued" ? "pending"
      : i < current ? "done"
      : i == current && job.status == "running" ? "active"
      : i == current && job.status != "done" ? "stopped"
      : "pending";
    seg.dataset.state = state;
    step.dataset.state = state;
    let width = state == "done" ? 100 : state == "active" || state == "stopped" ? (s.phase_progress || 0) * 100 : 0;
    fill.style.width = width + "%";
    seg.classList.toggle("is-indeterminate", state == "active" && !known_progress);
  }
  card.querySelector(".job-bar").classList.toggle("is-waiting", job.status == "queued");

  // The line under the bar.
  let parts = [];
  if (job.status == "queued") {
    parts.push(job.position > 1 ? `待機中 · ${job.position} 番目` : "まもなく開始");
  } else if (job.status == "running") {
    if (s.phase == "fetch") {
      parts.push("動画の情報を取得しています…");
    } else if (s.phase == "download") {
      let dl = s.dl || {};
      parts.push("ダウンロード中" + (dl.parts > 1 ? ` (${Math.min(dl.part, dl.parts)}/${dl.parts}: ${dl.part == 1 ? "映像" : "音声"})` : ""));
      if (dl.total) parts.push(`${fmt_size(dl.done)} / ${fmt_size(dl.total)}`);
      if (dl.speed) parts.push(fmt_size(dl.speed) + "/s");
      if (s.eta != null) parts.push(fmt_eta(s.eta));
    } else if (s.phase == "encode") {
      let length = s.length || s.duration || 0;
      parts.push("変換中");
      if (s.out_time != null) parts.push(length ? `${fmt_clock(s.out_time)} / ${fmt_clock(length)}` : fmt_clock(s.out_time));
      if (s.speed) parts.push(`${s.speed.toFixed(2)}倍速`);
      if (s.eta != null) parts.push(fmt_eta(s.eta));
    } else if (s.phase == "render" || s.phase == "ocr") {
      parts.push(s.phase == "render" ? "ページを画像に変換中" : "文字を認識中");
      if (s.pages) parts.push(`${s.page || 0} / ${s.pages} ページ`);
      if (s.eta != null) parts.push(fmt_eta(s.eta));
    } else if (s.phase == "finish") {
      parts.push("保存しています…");
    } else {
      parts.push("処理中…");
    }
    if (job.elapsed) parts.push(`経過 ${fmt_span(job.elapsed)}`);
  } else if (job.status == "done") {
    parts.push(`完了 · ${fmt_span(job.elapsed)}` + (s.size ? ` · ${fmt_size(s.size)}` : ""));
  } else if (job.status == "failed") {
    parts.push(job.message || "失敗しました。");
  } else if (job.status == "canceled") {
    parts.push("キャンセルしました。");
  }
  let status = card.querySelector(".job-status");
  status.textContent = parts.join(" · ");
  status.title = status.textContent;

  // Buttons, rebuilt only when the status changes.
  let actions = card.querySelector(".job-actions");
  if (actions.dataset.for != job.status + (job.result ? job.result.id : "")) {
    actions.dataset.for = job.status + (job.result ? job.result.id : "");
    actions.innerHTML = "";
    let button = (text, cls, fn) => {
      let b = document.createElement("button");
      b.type = "button";
      b.className = "job-btn " + cls;
      b.textContent = text;
      b.onclick = e => { e.stopPropagation(); fn(); };
      actions.appendChild(b);
      return b;
    };
    if (job.status == "running" || job.status == "queued") {
      button("キャンセル", "", () => {
        if (job.status == "running" && !confirm("このジョブを止めますか？ ここまでの処理は失われます。")) return;
        job_post(job.id, "/cancel");
      });
    } else {
      if (job.status == "done" && job.result) {
        let open = document.createElement("a");
        open.className = "job-btn is-primary";
        open.href = job.result.url;
        open.target = "_blank";
        open.rel = "noopener";
        open.textContent = "開く";
        actions.appendChild(open);
        button("一覧で見る", "", () => {
          location.href = "/file-uploader/?tag=" + encodeURIComponent(job.result.tag);
        });
      }
      if (job.status == "failed" && job.log) {
        button("詳細", "", () => show_error_popup(`${JOB_KINDS[job.kind] || job.kind}: ${job.title || job.source}`, job.log));
      }
      button("×", "is-close", () => job_post(job.id, "/dismiss"));
    }
  }
}
function job_post(id, suffix) {
  fetch(jobs_url("/" + id + suffix), { method: "POST", credentials: "same-origin" })
  .then(r => r.json())
  .then(data => {
    if (data && data.error) add_warning(data.error);
    jobs_poll();
  })
  .catch(err => show_fetch_error("Action failed", err));
}
function job_finished(job) {
  // (system-msg: kept when the files list is reloaded just after)
  let li = job.status == "done"
    ? add_info(`${JOB_NOUNS[job.kind] || "ジョブ"}が完了しました: ${h_text(job.result ? job.result.name : job.title)}`, "msg")
    : add_info(`${JOB_NOUNS[job.kind] || "ジョブ"}に失敗しました: ${h_text(job.message || "")}`, "warn");
  if (li) li.classList.add("system-msg");
  if (job.status == "done") ajax_reload();
  // A desktop notification when the page is not looked at (if allowed).
  try {
    if (document.hidden && window.Notification && Notification.permission == "granted") {
      new Notification(job.status == "done" ? "完了しました" : "失敗しました", { body: job.title || job.source, icon: "/favicon.ico" });
    }
  } catch (e) {}
}
// Text for add_message / add_warning, which take HTML.
function h_text(text) {
  let d = document.createElement("div");
  d.textContent = text || "";
  return d.innerHTML;
}

// The dialog to start a job: a URL (video or image), or the options for converting an
// uploaded video, a slideshow or the OCR of a PDF (opts.file, opts.name).
function open_job_dialog(opts = {}, button = null) {
  let menu = button ? button.closest("details") : null;
  if (menu) menu.open = false;
  close_job_dialog();
  let slide = opts.kind == "slideshow";
  let ocr = opts.kind == "pdf-ocr";
  let for_file = opts.kind == "video" || slide || ocr;
  let dialog = document.createElement("div");
  dialog.id = "job-dialog";
  dialog.innerHTML = `
    <form class="profile-card job-card" novalidate>
      <div class="profile-hero job-hero">
        <div class="job-hero-icon" aria-hidden="true">${slide ? "🖼" : ocr ? "📄" : for_file ? "🎞" : "⤓"}</div>
        <div>
          <h2 class="profile-title">${slide ? "スライドショーを作成" : ocr ? "文字認識 (OCR)" : for_file ? "MP4 (H.265) に変換" : "URL から保存"}</h2>
          <p class="profile-lead">${slide
            ? "このアップロードの画像をアップロード順に並べ、切り替え効果を付けた動画（MP4）にします。同じアップロードに音声ファイル（mp3 など）があれば BGM にします。「slideshow.mp4」ができます。"
            : ocr
            ? "PDF の各ページを画像（300 dpi の JPG）にして、その画像から文字を読み取ります。同じフォルダに各ページの「-001.jpg」…と、読み取った文字の「.ocr.txt」ができます。"
            : for_file
            ? "映像と音声だけを H.265 / AAC の MP4 に変換します（メタデータや字幕は含めません）。同じフォルダに「.h265.mp4」ができます。"
            : "YouTube などの動画ページや、動画・画像の URL を入力してください。サーバが取得して変換し、あなたのタグに保存します。"}</p>
        </div>
      </div>
      ${for_file ? `<p class="job-file"></p>` : `
      <label class="profile-field">
        <span class="profile-label">URL <em>*</em></span>
        <input name="url" type="url" inputmode="url" placeholder="https://www.youtube.com/watch?v=..." autocomplete="off" required>
      </label>
      <div class="job-choice" role="radiogroup" aria-label="種類">
        <label><input type="radio" name="kind" value="url-video" checked><span>動画</span></label>
        <label><input type="radio" name="kind" value="url-image"><span>画像</span></label>
      </div>`}
      <fieldset class="job-slide-options" hidden>
        <legend class="profile-label">1 枚の表示時間</legend>
        <div class="job-choice job-seconds" role="radiogroup" aria-label="1 枚の表示時間">
          ${[2, 3, 4, 5, 7, 10].map(n => `<label><input type="radio" name="seconds" value="${n}"${n == 4 ? " checked" : ""}><span>${n} 秒</span></label>`).join("")}
        </div>
        <div class="profile-label job-sub-label">切り替え効果</div>
        <div class="job-choice" role="radiogroup" aria-label="切り替え効果">
          <label><input type="radio" name="transition" value="random" checked><span>ランダム<small>ワイプ・スライドなど</small></span></label>
          <label><input type="radio" name="transition" value="fade"><span>フェード<small>落ち着いた感じ</small></span></label>
          <label><input type="radio" name="transition" value="none"><span>なし<small>パッと切り替え</small></span></label>
        </div>
        <p class="job-hint job-slide-length"></p>
      </fieldset>
      <fieldset class="job-ocr-options" hidden>
        <legend class="profile-label">言語</legend>
        <div class="job-choice" role="radiogroup" aria-label="言語">
          <label><input type="radio" name="lang" value="jpn" checked><span>日本語<small>英語まじりも可</small></span></label>
          <label><input type="radio" name="lang" value="eng"><span>英語のみ</span></label>
        </div>
        <p class="job-hint">1 ページに数秒かかります。ページを閉じても処理は続き、右下に進み具合が出ます。</p>
      </fieldset>
      <fieldset class="job-video-options">
        <legend class="profile-label">画質と時間</legend>
        <div class="job-choice job-quality" role="radiogroup" aria-label="画質と時間">
          <label><input type="radio" name="quality" value="quality"><span>高画質<small>とても時間がかかる</small></span></label>
          <label><input type="radio" name="quality" value="normal" checked><span>標準<small>おすすめ</small></span></label>
          <label><input type="radio" name="quality" value="fast"><span>速さ優先<small>ファイルが大きめ</small></span></label>
        </div>
        <details class="job-more">
          <summary>一部だけ（開始・終了時刻）</summary>
          <div class="job-times">
            <label class="profile-field"><span class="profile-label">開始</span><input name="start" placeholder="1:30" inputmode="numeric"></label>
            <label class="profile-field"><span class="profile-label">終了</span><input name="end" placeholder="2:45" inputmode="numeric"></label>
          </div>
          <p class="job-hint">90、1:30、1:02:03 のように入力します。空欄なら最初から・最後まで。</p>
        </details>
        <p class="job-hint">長い動画は変換に時間がかかります（標準で動画の長さの数倍程度）。ページを閉じても処理は続き、右下に進み具合が出ます。</p>
      </fieldset>
      <p class="profile-error" role="alert"></p>
      <div class="profile-actions">
        <button type="button" class="btn job-cancel">やめる</button>
        <button type="submit" class="btn btn-primary">${slide ? "作成を始める" : ocr ? "文字認識を始める" : for_file ? "変換を始める" : "保存を始める"}</button>
      </div>
    </form>`;
  document.body.appendChild(dialog);
  let form = dialog.querySelector("form");
  if (slide) {
    dialog.querySelector(".job-file").textContent = `${opts.count || 0} 枚の画像`
      + (opts.audio ? ` · BGM: ${opts.audio}` : " · BGM なし");
    let show_length = () => {
      let sec = parseInt(form.elements.seconds.value, 10) || 4;
      let fade = form.elements.transition.value == "none" ? 0 : 1;
      dialog.querySelector(".job-slide-length").textContent =
        `動画の長さは約 ${fmt_clock((opts.count || 0) * sec + fade)} になります。` + (opts.audio ? "BGM はこの長さで切って、最後をフェードアウトします。" : "");
    };
    for (let r of [...form.elements.seconds, ...form.elements.transition]) r.addEventListener("change", show_length);
    show_length();
  } else if (for_file) {
    dialog.querySelector(".job-file").textContent = opts.name || "";
  }
  let tools = window.job_tools;
  let update_kind = () => {
    let kind = for_file ? opts.kind : form.elements.kind.value;
    dialog.querySelector(".job-video-options").hidden = kind == "url-image" || slide || ocr;
    dialog.querySelector(".job-slide-options").hidden = !slide;
    dialog.querySelector(".job-ocr-options").hidden = !ocr;
    let error = dialog.querySelector(".profile-error");
    let missing = ocr ? tools && (!tools.pdftoppm || !tools.tesseract)
      : tools && (!tools.ffmpeg || !tools.sandbox || (kind == "url-video" && !tools.yt_dlp));
    error.textContent = missing ? "このサーバには必要なプログラムがそろっていないため、使えません。" : "";
  };
  if (!for_file) {
    for (let r of form.elements.kind) r.onchange = update_kind;
  }
  update_kind();
  dialog.querySelector(".job-cancel").onclick = close_job_dialog;
  dialog.addEventListener("mousedown", e => { if (e.target == dialog) close_job_dialog(); });
  dialog.addEventListener("keydown", e => { if (e.key == "Escape") close_job_dialog(); });
  form.addEventListener("submit", e => {
    e.preventDefault();
    let error = dialog.querySelector(".profile-error");
    let data = new FormData();
    let kind = for_file ? opts.kind : form.elements.kind.value;
    data.append("kind", kind);
    if (for_file) {
      data.append("file", opts.file);
    } else {
      let url = form.elements.url.value.trim();
      if (!/^https?:\/\/\S+$/i.test(url)) {
        error.textContent = "http:// か https:// で始まる URL を入力してください。";
        form.elements.url.focus();
        return;
      }
      data.append("url", url);
    }
    if (slide) {
      data.append("seconds", form.elements.seconds.value);
      data.append("transition", form.elements.transition.value);
    } else if (ocr) {
      data.append("lang", form.elements.lang.value);
    } else {
      data.append("quality", form.elements.quality.value);
      data.append("start", form.elements.start.value.trim());
      data.append("end", form.elements.end.value.trim());
    }
    let submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    error.textContent = "";
    fetch(jobs_url(), { method: "POST", body: data, credentials: "same-origin" })
    .then(r => r.json().catch(() => ({ error: `Server error (${r.status})` })))
    .then(res => {
      if (res.error) {
        error.textContent = res.error;
        submit.disabled = false;
        return;
      }
      close_job_dialog();
      // Ask once to notify when a long job ends while the page is in the background.
      try {
        if (window.Notification && Notification.permission == "default") Notification.requestPermission();
      } catch (e) {}
      let panel = jobs_panel();
      panel.classList.remove("is-collapsed");
      jobs_poll();
    })
    .catch(err => {
      error.textContent = "送信できませんでした: " + err;
      submit.disabled = false;
    });
  });
  requestAnimationFrame(() => {
    dialog.classList.add("is-visible");
    let first = for_file ? form.querySelector(slide ? "input[name=seconds]:checked" : ocr ? "input[name=lang]:checked" : "input[name=quality]:checked") : form.elements.url;
    first.focus();
  });
}
// Rename a file (in its folder). When the name is taken in the upload (in the trash
// too), the dialog says so and asks again: overwriting deletes that file.
function open_rename_dialog(id, name, button = null) {
  close_job_dialog();
  let dialog = document.createElement("div");
  dialog.id = "job-dialog";
  dialog.innerHTML = `
    <form class="profile-card job-card" novalidate>
      <div class="profile-hero job-hero">
        <div class="job-hero-icon" aria-hidden="true">✎</div>
        <div>
          <h2 class="profile-title">名前を変更</h2>
          <p class="profile-lead">フォルダはそのままで、ファイル名だけを変えます。空白は「_」になります。</p>
        </div>
      </div>
      <p class="job-file"></p>
      <label class="profile-field">
        <span class="profile-label">新しい名前</span>
        <input name="name" class="rename-input" autocomplete="off" spellcheck="false" required>
      </label>
      <p class="rename-conflict" role="alert" hidden></p>
      <p class="profile-error" role="alert"></p>
      <div class="profile-actions">
        <button type="button" class="btn job-cancel">やめる</button>
        <button type="submit" class="btn btn-primary">変更する</button>
      </div>
    </form>`;
  document.body.appendChild(dialog);
  let form = dialog.querySelector("form");
  let input = form.elements.name;
  let submit = form.querySelector("button[type=submit]");
  let conflict = dialog.querySelector(".rename-conflict");
  let error = dialog.querySelector(".profile-error");
  let overwrite = false;
  dialog.querySelector(".job-file").textContent = name;
  input.value = name;
  let reset = () => {
    overwrite = false;
    conflict.hidden = true;
    submit.textContent = "変更する";
    submit.classList.remove("is-danger");
  };
  input.addEventListener("input", () => {
    reset();
    error.textContent = "";
  });
  dialog.querySelector(".job-cancel").onclick = close_job_dialog;
  dialog.addEventListener("mousedown", e => { if (e.target == dialog) close_job_dialog(); });
  dialog.addEventListener("keydown", e => { if (e.key == "Escape") close_job_dialog(); });
  form.addEventListener("submit", e => {
    e.preventDefault();
    let value = input.value.trim();
    if (value === "" || /[\/\\]/.test(value)) {
      error.textContent = value === "" ? "名前を入力してください。" : "名前に / や \\ は使えません。";
      input.focus();
      return;
    }
    if (value === name) {
      close_job_dialog();
      return;
    }
    let data = new FormData();
    data.append("id", id);
    data.append("name", value);
    if (overwrite) data.append("overwrite", "1");
    submit.disabled = true;
    error.textContent = "";
    fetch("/file-uploader/rename?api=1", { method: "POST", body: data, credentials: "same-origin" })
    .then(r => r.json().catch(() => ({ error: `Server error (${r.status})` })))
    .then(res => {
      submit.disabled = false;
      if (res.conflict) {
        overwrite = true;
        conflict.innerHTML = `「${h_text(res.conflict.name)}」${res.conflict.trashed ? "はゴミ箱に" : "は"}すでにあります。`
          + `<br>上書きすると、今ある「${h_text(res.conflict.name)}」は削除され、元に戻せません。`;
        conflict.hidden = false;
        submit.textContent = "上書きする";
        submit.classList.add("is-danger");
        submit.focus();
        return;
      }
      if (res.error) {
        error.textContent = res.error;
        return;
      }
      close_job_dialog();
      let li = add_info(`名前を変更しました: ${h_text(res.file.name)}${res.replaced ? "（同じ名前のファイルを上書き）" : ""}`, "msg");
      if (li) li.classList.add("system-msg");
      ajax_reload();
    })
    .catch(err => {
      submit.disabled = false;
      error.textContent = "送信できませんでした: " + err;
    });
  });
  requestAnimationFrame(() => {
    dialog.classList.add("is-visible");
    input.focus();
    // Select the name without the extension, as file managers do.
    let dot = name.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : name.length);
  });
}
// ---- server messages (server/messages.js) ----
// Written by an administrator (anybody in the simple mode) for everybody: they stay among
// the messages and follow the list's reloads. A click hides one in this tab only.
function server_messages_hidden() {
  try {
    return new Set(JSON.parse(sessionStorage.getItem("server_messages_hidden") || "[]").map(String));
  } catch (e) {
    return new Set();
  }
}
// A URL in a message (kept in step with URL_PATTERN in server/messages.js); one at most.
const URL_PATTERN = /https?:\/\/[^\s<>"'`、。，．「」『』（）()［］【】]+/g;
function message_urls(text) {
  return String(text || "").match(URL_PATTERN) || [];
}
// Escaped, with the URL as a link (new tab) and newlines as <br>.
function server_message_html(text) {
  let o = "", at = 0;
  for (let m of String(text || "").matchAll(URL_PATTERN)) {
    o += h_text(text.slice(at, m.index));
    let url = m[0];
    o += `<a href="${h_text(url).replace(/"/g, "&quot;")}" target="_blank" rel="noopener noreferrer">${h_text(url)}</a>`;
    at = m.index + url.length;
  }
  o += h_text(text.slice(at));
  return o.replace(/\n/g, "<br>");
}
// One toast under "Welcome ...": the coming birthday and the server messages, each in
// turn (10 s) when there are several; each change slides in with a flash of its color.
let server_msg_timer = null;
let coming_up_html = "";   // "X's birthday, 1/2, is coming up." (HTML, set by the server)
function add_welcome(str) {
  let li = add_info(str, "msg");
  if (li) li.classList.add("welcome-msg");
}
function sync_server_messages(list) {
  if (embed_mode || !Array.isArray(list)) return;
  let info = document.getElementById("info");
  if (!info || !info.children[0]) return;
  let ul = info.children[0];
  let hidden = server_messages_hidden();
  let items = [];
  if (coming_up_html && !hidden.has("birthday")) items.push({ id: "birthday", html: coming_up_html, kind: "msg" });
  for (let m of list) {
    if (!hidden.has(String(m.id))) items.push({ id: String(m.id), html: server_message_html(m.text), kind: m.kind == "warn" ? "warn" : "msg", url: message_urls(m.text)[0] || "" });
  }
  let key = JSON.stringify(items.map(m => [m.id, m.html, m.kind]));
  let li = ul.querySelector("li.server-msg");
  if (li && li.dataset.key === key) return;
  clearInterval(server_msg_timer);
  server_msg_timer = null;
  if (items.length == 0) {
    if (li) li.remove();
    return;
  }
  if (!li) {
    li = document.createElement("li");
    li.className = "system-msg server-msg";
    li.title = "Click to hide (this tab)";
    li.innerHTML = "<p></p>";
    let welcome = ul.querySelector("li.welcome-msg");
    if (welcome) welcome.after(li);
    else ul.prepend(li);
  }
  li.dataset.key = key;
  li.onclick = e => {
    // A message with a URL: the click opens it (setup_info_dodge, on all the messages).
    if (li.dataset.url) {
      return;
    }
    li.remove();
    clearInterval(server_msg_timer);
    server_msg_timer = null;
    let ids = server_messages_hidden();
    for (let m of items) ids.add(m.id);
    try { sessionStorage.setItem("server_messages_hidden", JSON.stringify([...ids])); } catch (e) {}
  };
  let index = 0;
  let show = turning => {
    let m = items[index];
    let p = li.querySelector("p");
    li.dataset.url = m.url || "";
    li.title = m.url ? `Opens ${m.url}` : "Click to hide (this tab)";
    p.className = m.kind;
    p.innerHTML = m.html
      + (items.length > 1 ? `<span class="server-msg-dots" aria-hidden="true">${items.map((_, i) => `<i${i == index ? ' class="is-on"' : ""}></i>`).join("")}</span>` : "");
    if (turning) {
      // Restart the animation for each change.
      p.classList.remove("is-turning");
      void p.offsetWidth;
      p.classList.add("is-turning");
    }
  };
  show(false);
  if (items.length > 1) {
    server_msg_timer = setInterval(() => {
      if (!li.isConnected) return clearInterval(server_msg_timer);
      index = (index + 1) % items.length;
      show(true);
    }, 10000);
  }
}
// Add and remove the server messages.
function open_messages_dialog() {
  close_job_dialog();
  let dialog = document.createElement("div");
  dialog.id = "job-dialog";
  dialog.innerHTML = `
    <form class="profile-card job-card" novalidate>
      <div class="profile-hero job-hero">
        <div class="job-hero-icon" aria-hidden="true">📢</div>
        <div>
          <h2 class="profile-title">サーバメッセージ</h2>
          <p class="profile-lead">このページを開いた全員に、ほかのメッセージと一緒に表示されます。削除するまで出続けます。</p>
        </div>
      </div>
      <ul class="server-msg-list"><li class="server-msg-empty">読み込んでいます…</li></ul>
      <label class="profile-field">
        <span class="profile-label">新しいメッセージ</span>
        <textarea name="text" rows="3" maxlength="500" placeholder="例: 12/28〜1/4 はメンテナンスのため停止します"></textarea>
      </label>
      <p class="job-hint server-msg-url-hint">URL（http:// か https://）は 1 つまで書けます。メッセージをクリック（タップ）すると開きます。</p>
      <div class="job-choice" role="radiogroup" aria-label="種類">
        <label><input type="radio" name="kind" value="msg" checked><span>お知らせ</span></label>
        <label><input type="radio" name="kind" value="warn"><span>警告<small>赤で表示</small></span></label>
      </div>
      <p class="profile-error" role="alert"></p>
      <div class="profile-actions">
        <button type="button" class="btn job-cancel">閉じる</button>
        <button type="submit" class="btn btn-primary">追加する</button>
      </div>
    </form>`;
  document.body.appendChild(dialog);
  let form = dialog.querySelector("form");
  let list = dialog.querySelector(".server-msg-list");
  let error = dialog.querySelector(".profile-error");
  let submit = form.querySelector("button[type=submit]");
  let render = messages => {
    list.innerHTML = "";
    if (messages.length == 0) {
      list.innerHTML = `<li class="server-msg-empty">サーバメッセージはありません。</li>`;
    }
    for (let m of messages) {
      let li = document.createElement("li");
      li.className = "server-msg-item" + (m.kind == "warn" ? " is-warn" : "");
      li.innerHTML = `<div class="server-msg-text"></div><div class="server-msg-meta"></div>
        <button type="button" class="btn btn-small server-msg-delete">削除</button>`;
      li.querySelector(".server-msg-text").innerHTML = server_message_html(m.text);
      li.querySelector(".server-msg-meta").textContent = [m.created_by, m.created_at].filter(Boolean).join(" · ");
      li.querySelector(".server-msg-delete").onclick = () => {
        if (!confirm("このメッセージを削除しますか？ 全員の画面から消えます。")) return;
        send(`/file-uploader/messages/${m.id}/delete?api=1`, new FormData());
      };
      list.appendChild(li);
    }
  };
  let done = res => {
    if (res.error) {
      error.textContent = res.error;
      return false;
    }
    error.textContent = "";
    render(res.messages);
    sync_server_messages(res.messages);
    return true;
  };
  let send = (url, data) => {
    submit.disabled = true;
    return fetch(url, { method: "POST", body: data, credentials: "same-origin" })
    .then(r => r.json().catch(() => ({ error: `Server error (${r.status})` })))
    .then(res => { submit.disabled = false; return done(res); })
    .catch(err => { submit.disabled = false; error.textContent = "送信できませんでした: " + err; return false; });
  };
  fetch("/file-uploader/messages?api=1", { credentials: "same-origin", headers: { "Accept": "application/json" } })
  .then(r => r.json())
  .then(done)
  .catch(err => { error.textContent = "読み込めませんでした: " + err; });
  // Two URLs or more: a warning while typing, and no sending (the server refuses too).
  let url_hint = dialog.querySelector(".server-msg-url-hint");
  let too_many_urls = () => message_urls(form.elements.text.value).length > 1;
  form.elements.text.addEventListener("input", () => {
    let bad = too_many_urls();
    url_hint.classList.toggle("is-error", bad);
    url_hint.textContent = bad
      ? `URL は 1 つまでです（${message_urls(form.elements.text.value).length} つあります）。`
      : "URL（http:// か https://）は 1 つまで書けます。メッセージをクリック（タップ）すると開きます。";
    submit.disabled = bad;
  });
  dialog.querySelector(".job-cancel").onclick = close_job_dialog;
  dialog.addEventListener("mousedown", e => { if (e.target == dialog) close_job_dialog(); });
  dialog.addEventListener("keydown", e => { if (e.key == "Escape") close_job_dialog(); });
  form.addEventListener("submit", e => {
    e.preventDefault();
    let text = form.elements.text.value.trim();
    if (text === "") {
      error.textContent = "メッセージを入力してください。";
      form.elements.text.focus();
      return;
    }
    if (too_many_urls()) {
      error.textContent = "URL は 1 つまでです。";
      return;
    }
    let data = new FormData();
    data.append("text", text);
    data.append("kind", form.elements.kind.value);
    send("/file-uploader/messages?api=1", data).then(ok => {
      if (ok) form.elements.text.value = "";
    });
  });
  requestAnimationFrame(() => {
    dialog.classList.add("is-visible");
    form.elements.text.focus();
  });
}
function close_job_dialog() {
  let dialog = document.getElementById("job-dialog");
  if (dialog) dialog.remove();
}
