<?php
  include(dirname(__FILE__)."/../devel/initialize.php");
  include(dirname(__FILE__)."/file-uploader.php");

  if (isset($_GET['ajax'])) {
    show_body($files_per_page, $show_trash, $file_tag);
    echo "<div id='ajax-messages' style='display:none;' data-messages='" . htmlspecialchars(json_encode(array('msg' => $msg, 'warn' => $warn, 'notice' => $notice, 'error' => $error_popups, 'upload_code' => $upload_code)), ENT_QUOTES, 'UTF-8') . "'></div>";
    exit;
  }
?>
<?php
  function icon($name) {
    $paths = array(
      'upload'   => '<path d="M12 16V4m0 0-5 5m5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
      'folder'   => '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5m0-5-2 2m2-2 2 2"/>',
      'image'    => '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
      'images'   => '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
      'user'     => '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
      'cake'     => '<path d="M4 20V13a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7"/><path d="M2 20h20M4 15c2 1.5 4 1.5 6 0s4-1.5 6 0 4 1.5 4 0"/><path d="M12 11V7m0-4 1 2-1 2-1-2z"/>',
    );
    return "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\">{$paths[$name]}</svg>";
  }
  if (isset($_GET['embed'])) {
    // Compact upload button embedded by the LaTeX editor (an iframe of about 120x50).
    // After an upload the page reloads, which fires the iframe's load event the editor
    // listens to and makes it recompile.
?>
<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="utf-8">
    <title>Upload</title>
    <link rel="stylesheet" href="/file-uploader/file-uploader.css">
    <script type="text/javascript" src="/file-uploader/file-uploader.js"></script>
    <script type="text/javascript">
      <?php echo $js_init; ?>
      window.onload = function() {
        <?php echo $js_onload; ?>
      }
    </script>
  </head>
  <body class="embed">
    <div id="info" hidden><ul></ul></div>
    <div id="notice" hidden><p></p></div>
    <div id="busy" role="status"><span class="spinner"></span><span id="busy-text"></span></div>
    <div id="preview" hidden><img alt=""><span></span></div>
    <div id="error-popup" hidden><h2 id="error-popup-title"></h2><pre id="error-popup-detail"></pre></div>
    <div id="file-uploader-screen">
      <label class="overlap">
        <span class="drop-hint"><?php echo icon('upload'); ?><span>Drop</span></span>
        <input type="file" id="file-uploader-screen-selector" class="contents" name="files[]" multiple>
      </label>
    </div>
    <form id="file-uploader-form" method="POST" enctype="multipart/form-data" action="<?php echo get_full_url(); ?>">
      <label id="file-uploader-form-label" class="tb-btn tb-primary" title="Upload files into this LaTeX project (or drop them here)">
        <?php echo icon('upload'); ?><span>Upload</span>
        <input type="file" id="file-uploader-selector" name="files[]" multiple>
      </label>
    </form>
    <div id="body" hidden></div>
  </body>
</html>
<?php
    exit;
  }
  $on_birthday = isset($_GET['birthday']);
  $on_backgrounds = isset($_GET['background-reset']);
  $on_files = !$on_birthday && !$on_backgrounds;
?>
<!DOCTYPE html>
<html lang="ja">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>File uploader</title>
    <link rel="icon" href="/favicon.ico">
    <link rel="stylesheet" href="/file-uploader/file-uploader.css">
    <script type="text/javascript" src="/file-uploader/file-uploader.js"></script>
    <script type="text/javascript">
      <?php echo $js_init; ?>
      window.onload = function() {
        <?php echo $js_onload; ?>
        // Mark initial messages as system messages to prevent them from being cleared
        document.querySelectorAll('#info ul li').forEach(li => li.classList.add('system-msg'));
      }
    </script>
  </head>
  <body>
    <div id="info"><ul></ul></div>
    <div id="notice"><p></p></div>
    <div id="preview" aria-hidden="true"><img alt=""><span></span></div>
    <div id="drag-ghost" aria-hidden="true"></div>
    <div id="busy" role="status" aria-live="polite"><span class="spinner"></span><span id="busy-text">Working...</span></div>
    <div id="error-popup" role="alertdialog" aria-modal="true" aria-labelledby="error-popup-title">
      <div class="error-popup-box">
        <h2 id="error-popup-title">Error</h2>
        <pre id="error-popup-detail"></pre>
        <div class="error-popup-actions">
          <button type="button" class="btn" onclick="copy_error_popup()">Copy</button>
          <button type="button" class="btn btn-primary" onclick="close_error_popup()">Close</button>
        </div>
      </div>
    </div>
    <div id="file-uploader-screen">
      <label class="overlap">
        <span class="drop-hint"><?php echo icon('upload'); ?><span>Drop files or folders to upload</span></span>
        <input type="file" id="file-uploader-screen-selector" class="contents" name="files[]" multiple>
      </label>
    </div>
    <div id="side-bar">
      <div class="logo">
        <a href="/file-uploader/">
          <img src="/file-uploader/logo.png" alt="File uploader">
        </a>
      </div>
      <div class="tags-list">
        <?php show_tags_list($file_tag); ?>
        <?php show_links_list(); ?>
      </div>
    </div>
    <div id="top-bar">
      <ul>
        <li>
          <form id="file-uploader-form" method="POST" enctype="multipart/form-data" action="<?php echo get_full_url(); ?>">
            <label id="file-uploader-form-label" class="tb-btn tb-primary">
              <?php echo icon('upload'); ?><span>Upload</span>
              <input type="file" id="file-uploader-selector" name="files[]" multiple>
            </label>
          </form>
        </li>
        <li>
          <label class="tb-btn" title="Upload a folder; its subfolders are kept (you can also drop folders on the page)">
            <?php echo icon('folder'); ?><span>Folder</span>
            <input type="file" id="folder-uploader-selector" webkitdirectory multiple>
          </label>
        </li>
        <li class="tb-sep"></li>
        <li>
          <a class="tb-btn" onclick="set_background()" title="Add a background image by URL">
            <?php echo icon('image'); ?><span>Add background</span>
          </a>
        </li>
        <li>
          <a class="tb-btn<?php echo $on_backgrounds ? ' is-active' : ''; ?>" href="<?php echo $background_reset_url; ?>">
            <?php echo icon('images'); ?><span>Backgrounds</span>
          </a>
        </li>
        <li>
          <a class="tb-btn<?php echo $on_birthday ? ' is-active' : ''; ?>" href="<?php echo $birthday_url; ?>">
            <?php echo icon('cake'); ?><span>Birthdays</span>
          </a>
        </li>
        <li class="tb-user">
          <?php if ($user_unset) { ?>
          <a class="tb-btn tb-primary" onclick="open_profile()" title="Set the user name of this browser">
            <?php echo icon('user'); ?><span>Set your name</span>
          </a>
          <?php } else { ?>
          <a class="tb-btn" onclick="open_profile()" title="Your name, birthday and favorite (this browser)">
            <span class="tb-avatar" aria-hidden="true"><?php echo htmlspecialchars(mb_substr(unsafe_str($user_name), 0, 1)); ?></span><span><?php echo $user_name; ?></span>
          </a>
          <?php } ?>
        </li>
      </ul>
    </div>
    <div id="body">
      <?php show_body($files_per_page, $show_trash, $file_tag); ?>
    </div>
  </body>
</html>
