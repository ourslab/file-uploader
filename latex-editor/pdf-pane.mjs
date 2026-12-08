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
// Where a point of the pane (client coordinates) is in the document: the page under
// it and the fraction of that page, with the point's place in the pane, so that the
// same spot can be put back under it after the pages are laid out again.
function locate(cx, cy) {
  if (!pages.length) {
    return null;
  }
  const r = view.getBoundingClientRect();
  let best = 0;
  let best_dist = Infinity;
  pages.forEach((it, i) => {
    const w = it.wrap.getBoundingClientRect();
    const dist = cy < w.top ? w.top - cy : cy > w.bottom ? cy - w.bottom : 0;
    if (dist < best_dist) {
      best = i;
      best_dist = dist;
    }
  });
  const w = pages[best].wrap.getBoundingClientRect();
  return {
    index: best,
    fx: w.width ? (cx - w.left) / w.width : 0.5,
    fy: w.height ? (cy - w.top) / w.height : 0,
    px: cx - r.left,
    py: cy - r.top,
  };
}
function center_anchor() {
  const r = view.getBoundingClientRect();
  return locate(r.left + r.width / 2, r.top + r.height / 2);
}
// Lay out all pages, render the ones that will be on screen, then swap them in at
// the same relative scroll position (or with the anchor's spot under the same point
// of the pane, when zooming), so a recompile does not flash or jump.
async function layout(new_doc, anchor = null) {
  const my_token = ++token;
  const ratio = view.scrollHeight > view.clientHeight ? view.scrollTop / view.scrollHeight : 0;
  const width = Math.max(200, view.clientWidth - 32);
  const column = document.createElement("div");
  column.className = "pdf-pages";
  column.dataset.zoom = zoom;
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
  if (anchor && anchor.index >= items.length) {
    anchor = null;
  }
  const target = anchor
    ? Math.max(0, items[anchor.index].top + anchor.fy * items[anchor.index].viewport.height - anchor.py)
    : ratio * total;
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
  if (anchor) {
    const r = view.getBoundingClientRect();
    const w = items[anchor.index].wrap.getBoundingClientRect();
    view.scrollLeft += w.left + anchor.fx * w.width - (r.left + anchor.px);
    view.scrollTop += w.top + anchor.fy * w.height - (r.top + anchor.py);
  }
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
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 4;
function clamp_zoom(z) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}
function set_zoom(z, anchor = center_anchor()) {
  zoom = clamp_zoom(z);
  try {
    localStorage.setItem("latex-editor:zoom", zoom);
  } catch (e) {}
  show_zoom();
  if (doc) {
    layout(doc, anchor);
  }
}

// Ctrl + wheel (and a touchpad pinch, which browsers send as one) over the PDF zooms
// the PDF instead of the page. While it goes on, the pages are scaled with a CSS
// transform around the pointer; they are drawn again at the new zoom once it stops.
let gesture = null;
function preview_zoom() {
  const column = view.querySelector(".pdf-pages");
  if (!column || !gesture) {
    return;
  }
  const base = parseFloat(column.dataset.zoom) || zoom;
  column.style.transformOrigin = gesture.origin;
  column.style.transform = `scale(${gesture.zoom / base})`;
  zoom_label.textContent = Math.round(gesture.zoom * 100) + "%";
}
view.addEventListener("wheel", e => {
  if (!e.ctrlKey) {
    return;
  }
  e.preventDefault();
  if (!doc || !pages.length) {
    return;
  }
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view.clientHeight : 1;
  const dy = Math.max(-200, Math.min(200, e.deltaY * unit));
  if (!gesture) {
    const column = view.querySelector(".pdf-pages");
    const c = column.getBoundingClientRect();
    gesture = {
      zoom,
      anchor: locate(e.clientX, e.clientY),
      origin: `${e.clientX - c.left}px ${e.clientY - c.top}px`,
      timer: null,
    };
  }
  gesture.zoom = clamp_zoom(gesture.zoom * Math.exp(-dy * 0.002));
  preview_zoom();
  clearTimeout(gesture.timer);
  gesture.timer = setTimeout(() => {
    const g = gesture;
    gesture = null;
    if (Math.abs(g.zoom - zoom) > 0.001) {
      set_zoom(g.zoom, g.anchor);
    } else {
      const column = view.querySelector(".pdf-pages");
      if (column) column.style.transform = "";
      show_zoom();
    }
  }, 200);
}, { passive: false });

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
