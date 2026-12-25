// On-demand file conversions and the LaTeX compile.
// Uploading never converts anything; users pick a conversion from the files list.
"use strict";
const fs = require("fs");
const path = require("path");
const config = require("./config");
const { db } = require("./db");
const { q, run, ext_of, stem_of, dirname_of, safe_rel_path, time_stamp } = require("./util");

const TEX2PDF = path.join(__dirname, "tex2pdf.sh");
const TOOLS = path.join(__dirname, "..", "tools");
// Kept in step with jobs.VIDEO_EXTS (jobs.js needs this file, so not required from there).
const VIDEO_EXTS = ["mp4", "m4v", "mov", "mkv", "webm", "avi", "wmv", "flv", "mpg", "mpeg", "ts", "m2ts", "3gp", "ogv"];
// Music a slideshow takes from its upload.
const AUDIO_EXTS = ["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac"];
// The most pictures in one slideshow (each is held decoded while the video is made).
const SLIDESHOW_MAX = 200;
// ZIP extraction limits (zip bombs).
const ZIP_MAX_FILES = 5000;
const ZIP_MAX_BYTES = 4 * 1024 * 1024 * 1024;

// LaTeX engines (tex2pdf.sh). LaTeX runs twice; the (u)pLaTeX ones then run dvipdfmx.
const TEX_ENGINES = {
  "platex-dvipdfmx": "pLaTeX + dvipdfmx",
  "uplatex-dvipdfmx": "upLaTeX + dvipdfmx",
  "pdflatex": "pdfLaTeX",
  "lualatex": "LuaLaTeX",
  "xelatex": "XeLaTeX",
};
const TEX_ENGINE_DEFAULT = "platex-dvipdfmx";

function abs_storage(rel) {
  return path.join(config.storage_dir, rel);
}
function is_file(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (e) {
    return false;
  }
}
function is_dir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (e) {
    return false;
  }
}
function mtime(p) {
  try {
    return Math.floor(fs.statSync(p).mtimeMs / 1000);
  } catch (e) {
    return 0;
  }
}

// Run a shell command; on failure keep its output so it can be shown in an error popup.
async function sh(c, cmd, cwd) {
  let { status, output } = await run(cmd, cwd);
  if (status != 0) {
    let tail = output.replace(/\n$/, "").split("\n").slice(-30).join("\n");
    c.conv_errors.push(`$ ${cmd}\n(exit status ${status})\n${tail}`);
    return false;
  }
  return true;
}
function tail_of_file(p, lines = 40) {
  if (!is_file(p)) {
    return "";
  }
  return fs.readFileSync(p, "utf8").replace(/\n$/, "").split("\n").slice(-lines).join("\n");
}
function format_mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Engine for compiling file (absolute path): requested when it is a known engine, else a
// "% !TEX program = lualatex" line near the top of the file (the TeXworks magic
// comment), else the default (pLaTeX + dvipdfmx).
function tex_engine_of(file, requested = null) {
  if (requested && TEX_ENGINES[requested]) {
    return requested;
  }
  let head = "";
  try {
    let fd = fs.openSync(file, "r");
    let buf = Buffer.alloc(4096);
    let n = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    head = buf.slice(0, n).toString("utf8");
  } catch (e) {}
  let m = head.match(/^\s*%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*([A-Za-z0-9_-]+)/mi);
  if (m) {
    let name = m[1].toLowerCase();
    let aliases = {
      platex: "platex-dvipdfmx", uplatex: "uplatex-dvipdfmx", ptex2pdf: "platex-dvipdfmx",
      pdftex: "pdflatex", luatex: "lualatex", xetex: "xelatex",
    };
    name = aliases[name] || name;
    if (TEX_ENGINES[name]) {
      return name;
    }
  }
  return TEX_ENGINE_DEFAULT;
}

// Compile src (a .tex file in cwd).
// dst_dir: folder of the outputs, relative to the storage ("files/<tag>/<code>[/folder]");
//   the outputs are copied there when cwd is another folder (ZIP extraction).
// name_prefix: folder of src inside the upload ("chapter/"), for the record names.
// Returns 1 when the log shows problems, else 0.
async function tex_compile({ cwd, dst_dir, src, code, tag, name_prefix = "", engine = null }) {
  let base = src.replace(/\.tex$/, "");
  let out = `${base}.out.txt`;
  let pdf = `${base}.pdf`;
  engine = tex_engine_of(path.join(cwd, src), engine);
  let { status } = await run(`sh ${q(TEX2PDF)} ${q(engine)} ${q(src)}`, cwd);
  for (let ext of ["aux", "dvi", "log"]) {
    fs.rmSync(path.join(cwd, `${base}.${ext}`), { force: true });
  }
  if (dst_dir) {
    let dst = abs_storage(dst_dir);
    if (path.resolve(dst) !== path.resolve(cwd)) {
      fs.mkdirSync(dst, { recursive: true });
      for (let f of [out, pdf]) {
        if (is_file(path.join(cwd, f))) {
          fs.copyFileSync(path.join(cwd, f), path.join(dst, path.basename(f)));
        }
      }
    }
  }
  let ensure = (name, stt) => {
    let exists = db.prepare("SELECT id FROM SentFiles WHERE name = ? AND code = ?").get(name_prefix + name, code);
    let updated_at = written_at(dst_dir ? path.join(abs_storage(dst_dir), name) : path.join(cwd, name));
    if (exists) {
      db.prepare("UPDATE SentFiles SET updated_at = ? WHERE id = ?").run(updated_at, exists.id);
    } else {
      db.prepare("INSERT INTO SentFiles (name, path, code, tag, stt, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(name_prefix + name, `${dst_dir}/${name}`, code, tag, stt, updated_at);
    }
  };
  if (status == 0) {
    ensure(out, 0);
    ensure(pdf, 1);
  } else {
    ensure(out, 1);
  }
  let log = is_file(path.join(cwd, out)) ? fs.readFileSync(path.join(cwd, out), "latin1") : "";
  return /No pages of output|Emergency stop|pt too wide/.test(log) ? 1 : 0;
}
async function tex_compile_recursive(dir, code, tag, cwd) {
  let entries = fs.readdirSync(cwd).sort();
  for (let entry of entries) {
    let full = path.join(cwd, entry);
    let st = fs.lstatSync(full);
    if (st.isFile()) {
      if (entry.split(".").pop() == "tex") {
        await tex_compile({ cwd, dst_dir: dir, src: entry, code, tag });
      }
    } else if (st.isDirectory()) {
      await tex_compile_recursive(dir, code, tag, full);
    }
  }
}

// Make an image fit under image_size_limit_mb (e.g. a WordPress upload limit) while
// losing as little as possible: lower the JPEG quality step by step first, and only
// reduce the resolution when even the lowest quality is too large.
// Opaque images become JPEG; images with transparency stay PNG (lossless, resized if needed).
// Returns [ok, error, output name or null when no conversion was needed].
async function compress_image_for_upload(c, cwd, src, stem) {
  let limit = Math.floor(c.image_size_limit_mb * 1024 * 1024 * 0.98);
  let limit_label = `${c.image_size_limit_mb} MB`;
  let ext = ext_of(src);
  let size_of = p => fs.statSync(path.join(cwd, p)).size;
  if (["jpg", "jpeg", "png"].includes(ext) && size_of(src) <= limit) {
    c.conv_note = `${src} is already ${format_mb(size_of(src))} (limit ${limit_label}); no conversion needed.`;
    return [true, null, null];
  }
  let q_src = q(`${src}[0]`);
  let { output } = await run(`identify -format '%[opaque]' ${q_src} 2>/dev/null`, cwd);
  let has_alpha = output.trim().toLowerCase() === "false";
  let out_ext = has_alpha ? "png" : "jpg";
  let dst = `${stem}.web.${out_ext}`;
  let tmp = `_web_${process.pid}_${Date.now()}.${out_ext}`;
  let base = "-auto-orient -colorspace sRGB -strip";
  let png_opts = "-define png:compression-level=9 -define png:compression-filter=5";
  let attempts = [];
  if (has_alpha) {
    for (let scale of [100, 90, 80, 70, 60, 50, 40, 30]) attempts.push([scale, null]);
  } else {
    for (let quality of [92, 88, 85, 80, 75, 70]) attempts.push([100, quality]);
    for (let scale of [90, 80, 70, 60, 50, 40, 30]) attempts.push([scale, 85]);
  }
  for (let [scale, quality] of attempts) {
    let resize = scale < 100 ? `-resize ${scale}%` : "";
    let opts = quality === null ? png_opts : `-quality ${quality} -sampling-factor 4:2:0 -interlace JPEG`;
    if (!(await sh(c, `convert ${q_src} ${base} ${resize} ${opts} ${q(tmp)}`, cwd))) {
      fs.rmSync(path.join(cwd, tmp), { force: true });
      return [false, "ImageMagick could not convert the image.", null];
    }
    let size = size_of(tmp);
    if (size <= limit) {
      fs.renameSync(path.join(cwd, tmp), path.join(cwd, dst));
      let how = (quality === null ? "lossless PNG" : `JPEG quality ${quality}`) + (scale < 100 ? `, resized to ${scale}%` : ", original resolution");
      c.conv_note = `${dst}: ${format_mb(size_of(src))} → ${format_mb(size)} (${how}).`;
      return [true, null, dst];
    }
  }
  fs.rmSync(path.join(cwd, tmp), { force: true });
  return [false, `Could not get the image under ${limit_label}, even at 30% resolution.`, null];
}

function get_conversions(c) {
  let img_src_exts = c.img_exts.filter(e => e != "eps");
  let img_web_exts = c.img_exts.filter(e => e != "eps" && e != "gif");
  return {
    "tex-pdf":       { label: "Compile TeX → PDF",         exts: ["tex"], group: false },
    "zip-tex":       { label: "Compile all TeX in ZIP",    exts: ["zip"], group: false },
    "pdf-compress":  { label: "Compress PDF",              exts: ["pdf"], group: false },
    "pdf-merge":     { label: "Merge PDFs of this upload", exts: ["pdf"], group: true },
    "img-web":       { label: `Compress (≤ ${c.image_size_limit_mb} MB)`, exts: img_web_exts, group: false },
    "img-eps":       { label: "Convert to EPS",            exts: img_src_exts, group: false },
    "img-resize":    { label: "Resize (1024px JPG)",       exts: img_src_exts, group: false },
    "img-autolevel": { label: "Auto level",                exts: img_src_exts, group: false },
    "img-negate":    { label: "Negate colors",             exts: img_src_exts, group: false },
    "img-color":     { label: "Color convert",             exts: img_src_exts, group: false },
    "img-merge-pdf": { label: "Merge images into PDF",     exts: img_src_exts, group: true },
    "img-gif":       { label: "Images → GIF animation",    exts: img_src_exts, group: true },
    "img-mp4":       { label: "Images → MP4 video",        exts: img_src_exts, group: true },
    "img-clean":     { label: "Remove metadata (EXIF, GPS)", exts: img_src_exts, group: false },
    "pdf-jpg":       { label: "PDF → JPG (each page)",     exts: ["pdf"], group: false },
    "pdf-ocr":       { label: "PDF → JPG + text (OCR)",    exts: ["pdf"], group: false, job: "pdf-ocr" },
    "zip-extract":   { label: "Extract ZIP",               exts: ["zip"], group: false },
    // Jobs (jobs.js): run in the background with a progress bar. job: the kind of job.
    "img-slideshow": { label: "Images → slideshow (transitions, music)", exts: img_src_exts, group: true, job: "slideshow" },
    "video-h265":    { label: "Convert to MP4 (H.265)",    exts: VIDEO_EXTS, group: false, job: "video" },
  };
}
// Files produced by group conversions must not be fed back into them.
function is_generated_name(name) {
  return /^united_sorted_by_(name|sent)\.pdf$|\.compressed\.pdf$|^images_merged\.pdf$|^images_animation\.gif$|^images_video\.mp4$|^slideshow\.mp4$/.test(name);
}
// Active source files of an upload (same code) that a group conversion would use.
function get_group_sources(code, tag, exts) {
  return db.prepare("SELECT * FROM SentFiles WHERE stt = 1 AND code = ? AND tag = ? ORDER BY id ASC").all(code, tag)
    .filter(d => exts.includes(ext_of(d.name)) && !is_generated_name(d.name));
}
// The pictures (upload order) and the music (the first audio file, if any) of the
// upload of an image, for a slideshow.
function slideshow_sources(c, data) {
  let images = get_group_sources(data.code, data.tag, get_conversions(c)["img-slideshow"].exts);
  let audio = db.prepare("SELECT * FROM SentFiles WHERE stt = 1 AND code = ? AND tag = ? ORDER BY id ASC").all(data.code, data.tag)
    .find(d => AUDIO_EXTS.includes(ext_of(d.name))) || null;
  return { images, audio };
}
// Conversions available for one file record (used by the files list).
function get_conversions_for(c, data) {
  let ext = ext_of(data.name);
  let result = {};
  c.group_counts = c.group_counts || {};
  for (let [id, conv] of Object.entries(get_conversions(c))) {
    if (!conv.exts.includes(ext)) {
      continue;
    }
    if (conv.group) {
      if (is_generated_name(data.name)) {
        continue;
      }
      // The files list calls this for every row, so count sources once per upload.
      let key = `${id}|${data.code}|${data.tag}`;
      if (!(key in c.group_counts)) {
        c.group_counts[key] = get_group_sources(data.code, data.tag, conv.exts).length;
      }
      if (c.group_counts[key] < 2) {
        continue;
      }
    }
    result[id] = conv;
  }
  return result;
}
// When a generated file was put there. The ctime, not the mtime: files from a ZIP keep the
// times of the archive. Not simply now: a failed conversion leaves the earlier output.
function written_at(p) {
  try {
    return time_stamp(fs.statSync(p).ctime);
  } catch (e) {
    return time_stamp();
  }
}
// Insert a record for a generated file, or revive the existing one.
// Re-running a conversion overwrites the file, so it must reuse the same record.
function register_output(cwd, dst_dir, name, code, tag, stt = 1) {
  if (!is_file(path.join(cwd, name))) {
    return false;
  }
  let row = db.prepare("SELECT id FROM SentFiles WHERE name = ? AND code = ? AND tag = ?").get(name, code, tag);
  let updated_at = written_at(path.join(cwd, name));
  if (row) {
    db.prepare("UPDATE SentFiles SET stt = ?, updated_at = ? WHERE id = ?").run(stt, updated_at, row.id);
  } else {
    db.prepare("INSERT INTO SentFiles (name, path, code, tag, stt, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(name, `${dst_dir}/${name}`, code, tag, stt, updated_at);
  }
  return true;
}
// Upload directory (files/<tag>/<code>) of a record; names may contain folders.
function upload_root_of(data) {
  let suffix = "/" + data.name;
  if (data.path.endsWith(suffix)) {
    return data.path.slice(0, -suffix.length);
  }
  return dirname_of(data.path);
}

// Runs in the upload directory. Names are relative to it ("fig/a.png"), so the
// outputs of a file in a folder are written next to it ("fig/a.web.jpg").
async function run_conversion(c, conv_id, data) {
  let dst_dir = upload_root_of(data);
  let cwd = abs_storage(dst_dir);
  let { code, tag } = data;
  let src = data.name;
  let folder = dirname_of(src) == "." ? "" : dirname_of(src) + "/";
  let stem = folder + stem_of(src);
  let q_src = q(src);
  let outputs = [];
  switch (conv_id) {
    case "tex-pdf": {
      // TeX resolves \input and images from the folder of the .tex file.
      let tex_cwd = folder === "" ? cwd : path.join(cwd, folder);
      let local_stem = stem_of(src);
      let started = Math.floor(Date.now() / 1000);
      let problem = (await tex_compile({
        cwd: tex_cwd, dst_dir: dst_dir + (folder === "" ? "" : "/" + folder.replace(/\/$/, "")),
        src: src.slice(folder.length), code, tag, name_prefix: folder,
      })) != 0;
      let pdf_path = path.join(tex_cwd, `${local_stem}.pdf`);
      let pdf_made = is_file(pdf_path) && mtime(pdf_path) >= started - 1;
      let log_tail = tail_of_file(path.join(tex_cwd, `${local_stem}.out.txt`));
      if (!pdf_made) {
        c.conv_errors.push(`TeX log (${stem}.out.txt):\n${log_tail}`);
        return [false, "TeX compile failed."];
      }
      if (problem) {
        c.warn.push(`${stem}.pdf was compiled with warnings. See ${stem}.out.txt.`);
      }
      return [true, null];
    }
    case "zip-tex": {
      let temp = path.join(cwd, `_temp_${process.pid}_${Date.now()}`);
      fs.rmSync(temp, { recursive: true, force: true });
      fs.mkdirSync(temp);
      await sh(c, `unzip -o -d ${q(temp)} ${q_src}`, cwd);
      await tex_compile_recursive(dst_dir, code, tag, temp);
      fs.rmSync(temp, { recursive: true, force: true });
      if (c.conv_errors.length > 0) {
        return [false, "Could not extract the ZIP file."];
      }
      return [true, null];
    }
    case "pdf-compress": {
      let dst = `${stem}.compressed.pdf`;
      await sh(c, `gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.4 -dPDFSETTINGS=/ebook -dNOPAUSE -dQUIET -dBATCH -sOutputFile=${q(dst)} ${q_src}`, cwd);
      outputs.push(dst);
      break;
    }
    case "img-web": {
      let [ok, error, dst] = await compress_image_for_upload(c, cwd, src, stem);
      if (!ok) {
        return [false, error];
      }
      if (dst === null) {
        return [true, null];
      }
      outputs.push(dst);
      break;
    }
    case "img-eps": {
      let dst = `${stem}.eps`;
      await sh(c, `convert ${q_src} ${q(dst)}`, cwd);
      outputs.push(dst);
      break;
    }
    case "img-resize": {
      let dst = `${stem}.resized.jpg`;
      await sh(c, `convert ${q_src} -resize 1024x ${q(dst)}`, cwd);
      outputs.push(dst);
      break;
    }
    case "img-autolevel": {
      let dst = `${stem}.auto-level.png`;
      await sh(c, `convert ${q_src} -auto-level ${q(dst)}`, cwd);
      outputs.push(dst);
      break;
    }
    case "img-negate": {
      let dst = `${stem}.negate.png`;
      await sh(c, `convert ${q_src} -negate ${q(dst)}`, cwd);
      outputs.push(dst);
      break;
    }
    case "img-color": {
      let dst = `${stem}.color-convert.png`;
      await sh(c, `convert -fuzz 10% -fill "#33ff33" -opaque "#00ff00" ${q_src} ${q(dst)}`, cwd);
      await sh(c, `convert -fuzz 10% -fill "#0378ed" -opaque "#0000ff" ${q(dst)} ${q(dst)}`, cwd);
      outputs.push(dst);
      break;
    }
    case "pdf-merge": {
      let sources = get_group_sources(code, tag, get_conversions(c)[conv_id].exts);
      if (sources.length < 2) {
        return [false, "At least two PDFs are needed to merge."];
      }
      let by_sent = [];
      let by_name = [];
      for (let [i, s] of sources.entries()) {
        let resized = `_merge_${i}.resized.pdf`;
        await sh(c, `pdfjam --paper a4paper --no-landscape --fitpaper false --outfile ${q(resized)} ${q(s.name)}`, cwd);
        by_sent.push(q(resized));
        by_name.push([s.name, q(resized)]);
      }
      by_name.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      await sh(c, `pdfjam --paper a4paper --no-landscape --fitpaper false --outfile united_sorted_by_name.pdf ${by_name.map(x => x[1]).join(" ")}`, cwd);
      await sh(c, `pdfjam --paper a4paper --no-landscape --fitpaper false --outfile united_sorted_by_sent.pdf ${by_sent.join(" ")}`, cwd);
      await run(`rm -f ${by_sent.join(" ")}`, cwd);
      outputs.push("united_sorted_by_name.pdf", "united_sorted_by_sent.pdf");
      break;
    }
    case "img-merge-pdf": {
      let sources = get_group_sources(code, tag, get_conversions(c)[conv_id].exts);
      if (sources.length < 2) {
        return [false, "At least two images are needed to merge."];
      }
      let pages = [];
      for (let [i, s] of sources.entries()) {
        let page = `_page_${i}.resized.pdf`;
        await sh(c, `convert ${q(s.name)} -density 300 -units pixelsperinch -resize 3840x ${q(page)}`, cwd);
        pages.push(q(page));
      }
      await sh(c, `convert ${pages.join(" ")} images_merged.pdf`, cwd);
      await run(`rm -f ${pages.join(" ")}`, cwd);
      outputs.push("images_merged.pdf");
      break;
    }
    case "img-gif":
    case "img-mp4": {
      // The images of the upload, in upload order, as frames (3 per second) of one size.
      let sources = get_group_sources(code, tag, get_conversions(c)[conv_id].exts);
      if (sources.length < 2) {
        return [false, "At least two images are needed."];
      }
      let gif = conv_id == "img-gif";
      let size = gif ? "1024x768" : "1920x1080";
      let temp = path.join(cwd, `.frames_${process.pid}_${Date.now()}`);
      fs.mkdirSync(temp);
      try {
        for (let [i, s] of sources.entries()) {
          let frame = path.join(temp, `${String(i).padStart(4, "0")}.png`);
          await sh(c, `convert ${q(s.name + "[0]")} -auto-orient -resize ${size} -background black -gravity center -extent ${size} ${q(frame)}`, cwd);
        }
        let dst = gif ? "images_animation.gif" : "images_video.mp4";
        let filter = gif
          ? `-filter_complex ${q("[0:v] split [a][b];[a] palettegen [p];[b][p] paletteuse")}`
          : "-c:v libx265 -pix_fmt yuv420p -r 30 -tag:v hvc1 -x265-params log-level=error";
        await sh(c, `${q(path.join(TOOLS, "ffmpeg-sandbox"))} --rw ${q(temp)} -- -nostdin -hide_banner -loglevel error -y -framerate 3 -i %04d.png ${filter} out`
          + (gif ? ".gif" : ".mp4"), cwd);
        let made = path.join(temp, gif ? "out.gif" : "out.mp4");
        if (is_file(made)) {
          fs.renameSync(made, path.join(cwd, dst));
        }
        outputs.push(dst);
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
      break;
    }
    case "img-clean": {
      // tools/ffmpeg-image re-encodes only the picture (EXIF orientation applied):
      // no EXIF, GPS, comments or ICC profile. PNG stays PNG (transparency).
      let png = ext_of(src) == "png";
      let temp = path.join(cwd, `.clean_${process.pid}_${Date.now()}`);
      fs.mkdirSync(temp);
      try {
        await sh(c, `${q(path.join(TOOLS, "ffmpeg-image"))} --input-file ${q(path.join(cwd, src))}${png ? " --png" : ""}`, temp);
        let made = fs.readdirSync(temp).filter(n => /\.(jpg|png)$/.test(n));
        let dst = `${stem}.clean.${png ? "png" : "jpg"}`;
        if (made.length > 0) {
          fs.renameSync(path.join(temp, made[0]), path.join(cwd, dst));
        }
        outputs.push(dst);
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
      break;
    }
    case "pdf-jpg": {
      // One JPG per page (300 dpi): <name>-001.jpg, <name>-002.jpg, ...
      let pattern = `${stem}-%03d.jpg`;
      await sh(c, `convert -density 300 ${q_src} -background white -alpha remove -quality 92 -scene 1 ${q(pattern)}`, cwd);
      let base = path.basename(stem);
      let pages = fs.readdirSync(path.join(cwd, folder || ".")).filter(n => n.startsWith(`${base}-`) && /-\d{3,}\.jpg$/.test(n)).sort();
      for (let n of pages) {
        outputs.push(folder + n);
      }
      if (pages.length == 0) {
        return [false, "No page was converted."];
      }
      break;
    }
    case "zip-extract": {
      // Into a folder of this upload named after the ZIP: <name>/...
      let { output: listing } = await run(`unzip -Z -t ${q_src}`, cwd);
      let m = listing.match(/^(\d+) files?, (\d+) bytes uncompressed/m);
      if (!m) {
        c.conv_errors.push(listing.slice(-2000));
        return [false, "This is not a ZIP file that can be read."];
      }
      if (parseInt(m[1], 10) > ZIP_MAX_FILES || parseInt(m[2], 10) > ZIP_MAX_BYTES) {
        return [false, `The ZIP file is too large to extract here (${m[1]} files, ${format_mb(parseInt(m[2], 10))}).`];
      }
      let temp = path.join(cwd, `.unzip_${process.pid}_${Date.now()}`);
      fs.mkdirSync(temp);
      try {
        // -: no absolute paths or ".." (unzip removes them); -o: no questions.
        let r = await run(`unzip -o -q -d ${q(temp)} ${q_src}`, cwd);
        if (r.status > 1) {
          c.conv_errors.push(r.output.slice(-3000));
          return [false, "Could not extract the ZIP file."];
        }
        // Regular files only (no links), with names cleaned as uploads' are.
        let walk = (dir, rel) => {
          for (let entry of fs.readdirSync(dir).sort()) {
            let full = path.join(dir, entry);
            let st = fs.lstatSync(full);
            let name = rel ? `${rel}/${entry}` : entry;
            if (st.isDirectory()) {
              walk(full, name);
            } else if (st.isFile() && !/(^|\/)(__MACOSX|\.DS_Store)(\/|$)/.test(name)) {
              let clean = safe_rel_path(`${stem}/${name}`);
              if (clean === "" || clean.split("/").length < 2) continue;
              fs.mkdirSync(path.dirname(path.join(cwd, clean)), { recursive: true });
              fs.renameSync(full, path.join(cwd, clean));
              outputs.push(clean);
            }
          }
        };
        walk(temp, "");
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
      if (outputs.length == 0) {
        return [false, "The ZIP file has no files."];
      }
      break;
    }
    default:
      return [false, "Unknown conversion."];
  }
  let failed = outputs.filter(out => !register_output(cwd, dst_dir, out, code, tag));
  if (failed.length > 0) {
    return [false, `Conversion failed: ${failed.join(", ")}`];
  }
  if (c.conv_errors.length > 0) {
    return [false, "Conversion finished with errors."];
  }
  return [true, null];
}

module.exports = {
  VIDEO_EXTS, AUDIO_EXTS, SLIDESHOW_MAX, slideshow_sources, TEX_ENGINES, TEX_ENGINE_DEFAULT, tex_engine_of, tex_compile, get_conversions, get_conversions_for,
  register_output, upload_root_of, run_conversion, sh, is_file, is_dir, mtime, abs_storage,
};
