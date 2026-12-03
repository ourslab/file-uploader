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
  li.title = "Click to dismiss";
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
function add_notice(str, img, tried) {
  let color = ["rgb(250 50 100 / 0.7)", "rgb(250 250 50 / 0.7)"];
  let notice = document.getElementById("notice");
  let info = document.getElementById("info").children[0];
  notice.onclick = function() {
    notice.style["display"] = "none"; 
    notice_cancel = true;
  };
  if (tried == 0) {
    add_info(str, "notice");
  }
  if (notice_cancel == false) {
    if (notice_event != null) {
      setTimeout(() => {add_notice(str, img, tried + 1);}, 500);
    } else {
      notice.style.display = "block";
      if (img != "") {
        notice.children[0].innerHTML = "<ul><li><img></li><li>"+str+'</li><li><img></li></ul>';
        notice.children[0].children[0].children[0].children[0].src = img;
        notice.children[0].children[0].children[2].children[0].src = img;
      } else {
        notice.children[0].innerHTML = str;
      }
      notice.children[0].style['backgroundColor'] = color[0];
      notice_event = setTimeout(() => {notice.children[0].style['backgroundColor'] = color[1];}, 400);
      notice_event = setTimeout(() => {notice.children[0].style['backgroundColor'] = color[0];}, 800);
      notice_event = setTimeout(() => {notice.children[0].style['backgroundColor'] = color[1];}, 1200);
      notice_event = setTimeout(() => {notice_event = null;}, 2000);
      if (notice_hidden != null) {
        clearTimeout(notice_hidden);
      }
      notice_hidden = setTimeout(() => {notice.style.display = "none";}, 1600);
    }
  }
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
function upload_dragover(e) {
  if (!is_external_drag(e)) {
    return;
  }
  e.preventDefault();
  document.getElementById("file-uploader-screen").style["display"] = "block";
}
async function file_uploader_screen(e) {
  e.preventDefault();
  if (!is_external_drag(e)) {
    return;
  }
  if (e.dataTransfer.files) {
    if (e.dataTransfer.files.length) {
      document.getElementById("file-uploader-selector").files = e.dataTransfer.files;
      file_send();
    } else {
      e = await fetch(e.dataTransfer.getData("text/plain"), {mode: 'cors'});
      if (e.ok) {
        e.data = await e.arrayBuffer();
        e.file = new File([e.data], e.url.split('/').pop());
        e.dt = new DataTransfer();
        e.dt.items.add(e.file);
        document.getElementById("file-uploader-selector").files = e.dt.files; 
        file_send();
      } else {
        show_error_popup(`Failed to fetch '${e.url}'`, `HTTP ${e.status} ${e.statusText}`);
      }
    }
  }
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
  if (busy_count > 0 || selected_ids().length > 0 || document.querySelector("#body details[open]") || document.getElementById("error-popup").classList.contains("is-visible")) {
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
  
  let ajaxMessages = doc.getElementById('ajax-messages');
  if (ajaxMessages) {
    let data = JSON.parse(ajaxMessages.getAttribute('data-messages') || '{}');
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
}

// Setup next auto-reload timer
function setup_next_reload() {
  reload_clear();
  if (reload_span > 0) {
    reload_event = setTimeout(ajax_reload, reload_span);
  }
}

function file_send(e=null) {
  reload_clear();
  if (!is_removable_tag) {
    let proceed = confirm("You cannot remove the file you sent. Would you still like to continue?")
    if (!proceed) {
      ajax_reload();
      return;
    }
  }
  
  let formData = new FormData();
  let files1 = document.getElementById("file-uploader-selector").files;
  let files2 = document.getElementById("file-uploader-screen-selector").files;
  
  if (files1 && files1.length > 0) {
    for (let i = 0; i < files1.length; i++) {
      formData.append('files[]', files1[i]);
    }
  } else if (files2 && files2.length > 0) {
    for (let i = 0; i < files2.length; i++) {
      formData.append('files[]', files2[i]);
    }
  } else {
    ajax_reload();
    return;
  }
  
  document.getElementById("file-uploader-screen").style["display"] = "none";
  show_busy("Uploading...");

  let url = location.href + (location.href.includes('?') ? '&' : '?') + 'ajax=1';
  fetch_html(url, {
    method: 'POST',
    body: formData
  })
  .then(html => {
    update_body_html(html);
    if (embed_mode) {
      // Reloading fires the iframe load event; the LaTeX editor recompiles on it.
      location.reload();
    }
  })
  .catch(err => {
    show_fetch_error("Upload failed", err);
    ajax_reload();
  })
  .finally(() => {
    hide_busy();
    document.getElementById("file-uploader-selector").value = "";
    document.getElementById("file-uploader-screen-selector").value = "";
  });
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
  // A collapsed upload's visible checkbox shows "partly selected" for its hidden files.
  document.querySelectorAll("#body .file-row.code-collapsed.rail-start .file-check").forEach(box => {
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
      all.checked = n > 0 && n == checks.length;
      all.indeterminate = n > 0 && n < checks.length;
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
function apply_collapsed_codes() {
  document.querySelectorAll("#body .file-row").forEach(row => {
    let collapsed = collapsed_codes.has(row.dataset.code);
    row.classList.toggle("code-collapsed", collapsed);
    row.hidden = collapsed && !row.classList.contains("rail-start");
  });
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
  file_checks().forEach(c => c.checked = box.checked);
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
  let new_name = prompt("New user name");
  if (new_name) {
    document.body.appendChild(user_form = create_form());
    user_form.appendChild(create_form_input("user-name", new_name));
    return user_form.submit();
  }
}
function login() {
  document.body.appendChild(user_form = create_form());
  user_form.appendChild(create_form_input("login", ""));
  return user_form.submit();
}
function logout() {
  document.body.appendChild(user_form = create_form());
  user_form.appendChild(create_form_input("logout", ""));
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
function birthday_edit(name, date, favorite, remove=false, editdate=true) {
  let birthday_name, birthday_date, birthday_favorite;
  if (name) {
    birthday_name = name;
  } else {
    birthday_name = prompt("Username");
  }
  if (birthday_name) {
    if (remove) {
      let proceed = confirm(`本当に【${birthday_name}】さんの誕生日データを削除しますか？`);
      if (!proceed) {
        location.href = location.href;
        return;
      }
      birthday_date = "0000-00-00";
    } else {
      if (editdate) {
        if (date) {
          birthday_date = prompt(`誕生日を入力 (現在: ${date})`);
        } else {
          birthday_date = prompt("誕生日を入力 (形式: yyyy-mm-dd)");
        }
      } else {
        birthday_date = date;
      }
    }
    if (favorite) {
      birthday_favorite = prompt(`すきなものを入力 (現在: ${favorite})`);
    } else {
      birthday_favorite = prompt(`すきなものを入力`);
    }
    if (birthday_date) {
      birthday_date = birthday_date.split("-");
      if(birthday_date.length == 3){
        birthday_date[0] = parseInt(birthday_date[0]);
        birthday_date[1] = parseInt(birthday_date[1]);
        birthday_date[2] = parseInt(birthday_date[2]);
        if (!editdate && birthday_date[0] == 0 && birthday_date[1] == 0 && birthday_date[2] == 0) {
          birthday_edit(name, date, favorite, remove=false, editdate=true);
        }
        document.body.appendChild(user_form = create_form());
        user_form.appendChild(create_form_input("birthday-name", birthday_name));
        user_form.appendChild(create_form_input("birthday-year", birthday_date[0]));
        user_form.appendChild(create_form_input("birthday-month", birthday_date[1]));
        user_form.appendChild(create_form_input("birthday-day", birthday_date[2]));
        user_form.appendChild(create_form_input("birthday-favorite", birthday_favorite));
        return user_form.submit();
      }
    }
  }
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
    let box = row.querySelector(".file-check");
    let ids = box && box.checked ? selected_ids() : [row.dataset.id];
    e.dataTransfer.setData(MOVE_TYPE, ids.join(","));
    e.dataTransfer.effectAllowed = "move";
    let ghost = document.getElementById("drag-ghost");
    ghost.textContent = ids.length == 1 ? row.querySelector(".file-name").textContent : `${ids.length} files`;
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
  document.addEventListener("keydown", function(e) {
    if (e.key == "Escape") {
      close_error_popup();
      document.querySelectorAll("#body details.menu[open]").forEach(menu => menu.open = false);
    }
  });
  document.getElementById("file-uploader-selector").addEventListener("click", reload_clear);
  document.getElementById("file-uploader-selector").addEventListener("change", file_send);
  document.getElementById("file-uploader-screen-selector").addEventListener("change", file_send);
});
