<?php
  include(dirname(__FILE__)."/show-tags-list.php");
  include(dirname(__FILE__)."/conversions.php");
  include(dirname(__FILE__)."/show-files-list.php");
  include(dirname(__FILE__)."/show-backgrounds-list.php");
  include(dirname(__FILE__)."/show-birthdays-list.php");
  if (file_exists(dirname(__FILE__)."/file-uploader-tricks.php")) {
    include(dirname(__FILE__)."/file-uploader-tricks.php");
  } else {
    $js_onload .= "show_background(\"{$background_url}\");";
  }
  function show_body($files_per_page, $show_trash, $file_tag) {
    if (isset($_GET['birthday'])) {
      show_birthday_list();
    } else if (isset($_GET['background-reset'])) {
      show_backgrounds_list();
    } else {
      show_files_list($files_per_page, $show_trash, $file_tag);
    }
  }
  if (!empty($_GET['tag'])) {
    $file_tag = safe_str($_GET['tag']);
  } else {
    // A browser without a user name is "public" until a name is set.
    $file_tag = $user_name;
  }
  // ?code= uploads into an existing upload (used by the LaTeX editor, which embeds
  // this page with &embed). Codes are timestamps (YmdHis) or the older xxx-xxx-xxx form.
  $code = null;
  if (!empty($_GET['code'])) {
    $code_specified = safe_str($_GET['code']);
    if (preg_match('/^[0-9]{14}$|^[0-9A-Za-z]{3}-[0-9A-Za-z]{3}-[0-9A-Za-z]{3}$/', $code_specified)) {
      $code = $code_specified;
      $convert_enabled = false;
      // Store files where the LaTeX editor looks for them: files/<tag of the code>/<code>.
      if ($data = sql_data(sql_select("SentFiles", "tag", "code='{$code}'"))) {
        $file_tag = $data['tag'];
      }
      if (!isset($_GET['embed'])) {
        array_push($msg, "The File upload code is manually specified as {$code}.");
        array_push($msg, "You cannot convert files in this mode.");
      }
    } else {
      array_push($warn, "The upload code is invalid and was ignored.");
    }
  }
  // Files dropped on a file or folder of the list are added to that upload
  // (upload-into); the second and later requests of a large (folder) upload continue
  // the same upload (upload-code). Either must be an upload of this tag.
  $upload_code = null;
  foreach (array('upload-code', 'upload-into') as $key) {
    if ($code === null && !empty($_POST[$key]) && !empty($_FILES['files'])) {
      $given = safe_str($_POST[$key]);
      if (preg_match('/^[0-9]{14}$|^[0-9A-Za-z]{3}-[0-9A-Za-z]{3}-[0-9A-Za-z]{3}$/', $given)) {
        $owner = sql_data(sql_select("SentFiles", "tag", "code='{$given}' AND tag='{$file_tag}'"));
        if ($owner) {
          $code = $given;
        }
      }
      if ($code === null && $key == 'upload-into') {
        array_push($warn, "The upload to add the files to was not found; they were uploaded as a new upload.");
      }
    }
  }
  $show_trash = isset($_GET['trash']);
  if (isset($_GET['background-reset'])) {
    $background_reset_url = get_temp_full_url(null, null, 'background-reset');
  } else {
    $background_reset_url = get_temp_full_url('background-reset', null, null);
  }
  if (isset($_GET['birthday'])) {
    $birthday_url = get_temp_full_url(null, null, "birthday");
  } else {
    $birthday_url = get_temp_full_url("birthday", null, null);
  }
  process_backgrounds_set();
  process_backgrounds_reset();
  process_files_pack($file_tag);
  process_files_sent($file_tag, $code);
  process_files_convert();
  maintain_trash();
  process_files_bulk();
  process_files_move();
  process_link_add();
  process_link_remove();
  process_birthday();
  $js_init .= "reload_span = {$reload_time};";
  if ($reload_time > 0) {
    $js_onload .= "setup_next_reload();";
  }
  $js_onload .= "document.body.ondragover = upload_dragover;";
  $js_onload .= "document.body.ondrop = file_uploader_screen;";
  $js_onload .= "document.body.onmouseover = hide_upload_screen;";
  $js_onload .= "document.body.ondragleave = function(e){if (!e.relatedTarget) hide_upload_screen();};";
  // The profile dialog (user name, birthday and favorite) and when it opens by itself:
  // to set a name, or to fill in a missing birthday.
  $profile = array(
    'name' => $user_unset ? "" : unsafe_str($user_name),
    'unset' => $user_unset,
    'birthday' => ($user_birth_y > 0 && $user_birth_m > 0 && $user_birth_d > 0) ? sprintf("%04d-%02d-%02d", $user_birth_y, $user_birth_m, $user_birth_d) : "",
    'favorite' => unsafe_str($user_birth_favorite),
    'names' => array(),
  );
  $query = sql_select("Users", "name", "name!='public'", "name");
  while ($data = sql_data($query)) {
    $profile['names'][] = unsafe_str($data['name']);
  }
  $js_init .= "profile = " . json_encode($profile, JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) . ";";
  if ($public_mode == false) {
    if ($user_unset) {
      $js_onload .= "open_profile({ auto: true });";
    } else if ($user_name != "public" && $profile['birthday'] == "") {
      $js_onload .= "open_profile({ auto: true, focus: \"birthday\" });";
    }
  }
  if (is_removable_file($file_tag)) {
    $js_init .= "is_removable_tag = true;";
  } else {
    $js_init .= "is_removable_tag = false;";
  }
  $js_init .= "user_name = \"{$user_name}\";";
  // Large uploads are split into requests that stay under these PHP limits.
  function ini_bytes($value) {
    $value = trim($value);
    $n = floatval($value);
    switch (strtolower(substr($value, -1))) {
      case 'g': $n *= 1024;
      case 'm': $n *= 1024;
      case 'k': $n *= 1024;
    }
    return intval($n);
  }
  $js_init .= "upload_max_files = " . max(1, intval(ini_get('max_file_uploads'))) . ";";
  $js_init .= "upload_max_bytes = " . ini_bytes(ini_get('post_max_size')) . ";";
  $js_flags = JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP;
  foreach ($msg as $m) {
    $js_onload .= "add_message(" . json_encode($m, $js_flags) . ");";
  }
  foreach ($warn as $w) {
    $js_onload .= "add_warning(" . json_encode($w, $js_flags) . ");";
  }
  foreach ($notice as $n) {
    $js_onload .= "add_notice(" . json_encode($n[0], $js_flags) . ", " . json_encode($n[1], $js_flags) . ", 0);";
  }
  foreach ($error_popups as $e) {
    $js_onload .= "show_error_popup(" . json_encode($e[0], $js_flags) . ", " . json_encode($e[1], $js_flags) . ");";
  }
  if (isset($_GET['embed'])) {
    // Embedded upload button (LaTeX editor): only file drop handling, no messages.
    $js_init .= "embed_mode = true;";
    $js_onload = "document.body.ondragover = upload_dragover;";
    $js_onload .= "document.body.ondrop = file_uploader_screen;";
    $js_onload .= "document.body.ondragleave = function(e){if (!e.relatedTarget) document.getElementById(\"file-uploader-screen\").style[\"display\"] = \"none\";};";
    foreach ($warn as $w) {
      $js_onload .= "add_warning(" . json_encode($w, $js_flags) . ");";
    }
  }
?>
