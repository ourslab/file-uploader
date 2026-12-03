// PDF preview pane: renders every page with pdf.js in one scrolling column and keeps
// the scroll position across recompiles. Falls back to the browser's own PDF viewer
// when pdf.js (the latex-editor/pdf.js submodule build) is not available.
const view = document.getElementById("pdf-view");
const zoom_label = document.getElementById("zoom-label");
const page_label = document.getElementById("page-label");
let lib = null;
let doc = null;
let pages = [];
let zoom = 1;
let token = 0;
let observer = null;
let current_url = null;

try {
  zoom = parseFloat(localStorage.getItem("latex-editor:zoom")) || 1;
} catch (e) {}

try {
  lib = await import("./pdf.js/build/pdf.mjs");
  lib.GlobalWorkerOptions.workerSrc = "/latex-editor/pdf.js/build/pdf.worker.mjs";
} catch (e) {
  console.warn("pdf.js is not available; using the browser PDF viewer.", e);
}

function show_zoom() {
  zoom_label.textContent = Math.round(zoom * 100) + "%";
}
async function render_page(item) {
  if (item.rendered) {
    return;
  }
  item.rendered = true;
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(item.viewport.width * dpr);
  canvas.height = Math.floor(item.viewport.height * dpr);
  canvas.style.width = item.viewport.width + "px";
  canvas.style.height = item.viewport.height + "px";
  await item.page.render({
    canvasContext: canvas.getContext("2d"),
    viewport: item.viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
  }).promise;
  item.wrap.replaceChildren(canvas);
}
function update_page_label() {
  if (!pages.length) {
    page_label.textContent = "";
    return;
  }
  const middle = view.scrollTop + view.clientHeight / 3;
  let n = 1;
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].wrap.offsetTop <= middle) {
      n = i + 1;
    }
  }
  page_label.textContent = `${n} / ${pages.length}`;
}
// Lay out all pages, render the ones that will be on screen, then swap them in at
// the same relative scroll position, so a recompile does not flash or jump.
async function layout(new_doc) {
  const my_token = ++token;
  const ratio = view.scrollHeight > view.clientHeight ? view.scrollTop / view.scrollHeight : 0;
  const width = Math.max(200, view.clientWidth - 32);
  const column = document.createElement("div");
  column.className = "pdf-pages";
  const items = [];
  let total = 16;
  for (let i = 1; i <= new_doc.numPages; i++) {
    const page = await new_doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (width / base.width) * zoom });
    const wrap = document.createElement("div");
    wrap.className = "pdf-page";
    wrap.style.width = viewport.width + "px";
    wrap.style.height = viewport.height + "px";
    wrap.dataset.index = i - 1;
    column.appendChild(wrap);
    items.push({ page, viewport, wrap, rendered: false, top: total });
    total += viewport.height + 16;
  }
  if (my_token !== token) {
    return;
  }
  const target = ratio * total;
  const visible = items.filter(it => it.top + it.viewport.height >= target - 50 && it.top <= target + view.clientHeight + 50);
  await Promise.all(visible.map(render_page));
  if (my_token !== token) {
    return;
  }
  if (observer) {
    observer.disconnect();
  }
  view.replaceChildren(column);
  view.scrollTop = target;
  pages = items;
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        render_page(items[entry.target.dataset.index]);
      }
    }
  }, { root: view, rootMargin: "600px 0px" });
  items.forEach(it => observer.observe(it.wrap));
  update_page_label();
}
async function load(url) {
  current_url = url;
  if (!lib) {
    const frame = document.createElement("iframe");
    frame.className = "pdf-frame";
    frame.src = url;
    view.replaceChildren(frame);
    return;
  }
  try {
    const new_doc = await lib.getDocument({
      url,
      cMapUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@latest/cmaps/",
      cMapPacked: true,
    }).promise;
    if (url !== current_url) {
      new_doc.destroy();
      return;
    }
    const old = doc;
    doc = new_doc;
    await layout(doc);
    if (old) {
      old.destroy();
    }
  } catch (e) {
    console.error(e);
  }
}
function set_zoom(z) {
  zoom = Math.min(4, Math.max(0.3, z));
  try {
    localStorage.setItem("latex-editor:zoom", zoom);
  } catch (e) {}
  show_zoom();
  if (doc) {
    layout(doc);
  }
}

document.getElementById("zoom-in").addEventListener("click", () => set_zoom(zoom * 1.2));
document.getElementById("zoom-out").addEventListener("click", () => set_zoom(zoom / 1.2));
view.addEventListener("scroll", update_page_label);
let resize_timer = null;
let last_width = view.clientWidth;
new ResizeObserver(() => {
  // Ignore the pane being hidden (Log tab) and tiny changes.
  if (view.clientWidth === 0 || Math.abs(view.clientWidth - last_width) < 8) {
    return;
  }
  last_width = view.clientWidth;
  clearTimeout(resize_timer);
  resize_timer = setTimeout(() => doc && layout(doc), 200);
}).observe(view);
show_zoom();

window.pdf_pane = { load };
if (window.pdf_pending_url) {
  load(window.pdf_pending_url);
}
