<?php
  include(dirname(__FILE__)."/../devel/initialize.php");
  include(dirname(__FILE__)."/latex-editor.php");
?>
<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title><?php echo $top_level; ?> - LaTeX Editor</title>
    <link rel="icon" href="/favicon.ico">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.css">
    <link rel="stylesheet" href="/latex-editor/latex-editor.css">
    <script src="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.js"></script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/mode/stex/stex.min.js"></script>
    <script type="text/javascript" src="/latex-editor/latex-editor.js"></script>
    <script type="text/javascript">
      <?php echo $js_init; ?>
    </script>
    <script type="module" src="/latex-editor/pdf-pane.mjs"></script>
  </head>
  <body>
    <header id="top-bar">
      <a class="brand" href="/file-uploader/?tag=<?php echo $file_tag; ?>" title="Back to the file uploader">
        <img src="/file-uploader/logo.png" alt="File uploader">
      </a>
      <div class="project">
        <span class="project-file" id="project-file"></span>
        <span class="project-meta"><?php echo $file_tag; ?> / <?php echo $code; ?></span>
      </div>
      <div class="toolbar">
        <button type="button" id="compile" class="btn btn-primary" title="Save and compile (Ctrl+S)">
          <span class="status-dot"></span><span id="compile-label">Compile</span>
        </button>
        <select id="engine" class="engine" title="TeX engine (also set by a &quot;% !TEX program = lualatex&quot; line in the main file)">
          <?php foreach ($tex_engines as $id => $label) { echo "<option value=\"{$id}\">{$label}</option>"; } ?>
        </select>
        <label class="switch" title="Save and compile 2 seconds after you stop typing. Off: only save.">
          <input type="checkbox" id="auto-compile"><span>Auto</span>
        </label>
        <span id="status" class="status"></span>
        <iframe id="uploader" title="Upload files to this project" src="<?php echo "/file-uploader/?code={$code}&embed&reload=0"; ?>"></iframe>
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
</html>
