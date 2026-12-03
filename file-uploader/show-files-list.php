<?php 
  function is_removable_file($file_tag) {
    global $user_name, $admin;
    $query = sql_select("Users", "*", "name='{$file_tag}'");
    if ($query->rowCount() == 0) {
      return TRUE;
    } else if ($file_tag == $user_name) {
      return TRUE;
    } else if ($file_tag == "public") {
      return TRUE;
    } else if ($admin) {
      return TRUE;
    }
    return FALSE;
  }
  // Delete a record, and its file only when no other record still points at it.
  // Older versions could create several records for one overwritten file (e.g. compressed.pdf).
  function remove_file_record($data) {
    $file_id = intval($data['id']);
    sql_delete("SentFiles", "id={$file_id}");
    $query = sql_select("SentFiles", "id", "path='{$data['path']}'");
    if ($query->rowCount() == 0 && is_file($data['path'])) {
      unlink($data['path']);
    }
  }
  // Pack = zip the active files of one upload (same code), i.e. exactly the rows
  // that light up in the files list when hovering a Pack button.
  function pack_members($code, $tag) {
    $zip_name = "{$code}.zip";
    $members = array();
    $query = sql_select("SentFiles", "*", "stt=1 AND code='{$code}' AND tag='{$tag}'", "id ASC");
    while ($data = sql_data($query)) {
      if ($data['name'] != $zip_name) {
        $members[] = $data;
      }
    }
    return $members;
  }
  function process_files_zip($zip_tag) {
    if (empty($_POST['zip'])) {
      return;
    }
    global $msg, $warn, $error_popups, $conv_errors;
    $zip_code = safe_str($_POST['zip']);
    $zip_name = "{$zip_code}.zip";
    $members = pack_members($zip_code, $zip_tag);
    if (count($members) == 0) {
      array_push($warn, "There is no file to pack in this upload.");
      return;
    }
    $dir = dirname($members[0]['path']);
    $names = array();
    foreach ($members as $data) {
      if (dirname($data['path']) == $dir && is_file($data['path'])) {
        $names[] = escapeshellarg($data['name']);
      }
    }
    $cwd = getcwd();
    chdir($dir);
    if (is_file($zip_name)) {
      unlink($zip_name);
    }
    $conv_errors = array();
    $ok = count($names) > 0 && sh("zip -q " . escapeshellarg($zip_name) . " " . implode(" ", $names));
    if ($ok) {
      register_output($dir, $zip_name, $zip_code, $zip_tag);
    }
    chdir($cwd);
    if ($ok) {
      array_push($msg, "Packed " . plural_files(count($names)) . " into {$zip_name}.");
    } else {
      array_push($warn, "Pack failed.");
      array_push($error_popups, ["Pack failed: {$zip_name}", count($names) == 0 ? "No file of this upload exists on the server." : implode("\n\n", $conv_errors)]);
    }
  }
  function process_files_sent($file_tag, $code) {
    if (is_null($code)) {
      while (1) {
        $code = date("YmdHis");
        $query = sql_select("SentFiles", "id", "code='$code'");
        if ($query->rowCount() == 0) {
          break;
        }
        sleep(1);
      }
    } else {
      $query = sql_select("SentFiles", "tag", "code='{$code}'");
      if ($data = sql_data($query)) {
        if (is_removable_file($data['tag']) == false) {
          if (!empty($_FILES['files'])) {
            global $warn;
            array_push($warn, "You cannot upload into this upload code: it belongs to another user.");
          }
          return null;
        }
      }
    }
    if (!empty($_FILES['files'])) {
      $dst_dir = "files/{$file_tag}/{$code}";
      if (is_dir($dst_dir) == false) {
        mkdir($dst_dir, 0755, true);
      }
      $files_count = 0;
      $upload_errors = array();
      for ($a = 0; $a < count($_FILES['files']['name']); $a++) {
        $temp_path = $_FILES['files']['tmp_name'][$a];
        $file_name = safe_str($_FILES['files']['name'][$a]);
        if (is_uploaded_file($temp_path) == false) {
          $upload_errors[] = "{$file_name}: upload error code {$_FILES['files']['error'][$a]}";
          continue;
        } else {
          $files_count += 1;
        }
        $file_ext = explode('.', $file_name);
        $file_ext = array_pop($file_ext);
        if ($file_ext == "php") {
          $file_name .= ".txt";
        }
        $file_path = "{$dst_dir}/{$file_name}";
        move_uploaded_file($temp_path, $file_path);
        $query = sql_select("SentFiles", "id", "name='{$file_name}' and code='{$code}'");
        if ($data = sql_data($query)) {
          sql_update("SentFiles", "stt=1", "id={$data['id']}");
        } else {
          sql_insert("SentFiles", "id,name,path,code,tag,stt", "0,'$file_name','$file_path','$code','$file_tag',1");
        }
      }
      if (count($upload_errors) > 0) {
        global $error_popups;
        array_push($error_popups, ["Some files could not be uploaded", implode("\n", $upload_errors) . "\n\n(1: too large for upload_max_filesize, 2: too large for the form, 3: partial upload, 4: no file, 6: no temp dir, 7: cannot write to disk)"]);
      }
      if ($files_count == 0) {
        global $warn;
        array_push($warn, "Some error occurred while submitting your file.");
      } else if ($files_count == 1) {
        global $msg;
        array_push($msg, "Your file has been successfully submitted.");
      } else {
        global $msg;
        array_push($msg, "Your files have been successfully submitted.");
      }
    }
  }
  // Hidden files (stt=0) are the trash. hidden_at records when a file entered it,
  // and files older than $trash_retention_days are removed permanently.
  function maintain_trash() {
    global $DBH, $trash_retention_days, $warn, $admin;
    static $column_ready = null;
    if ($column_ready === null) {
      try {
        $column_ready = $DBH->query("SHOW COLUMNS FROM SentFiles LIKE 'hidden_at'")->rowCount() > 0;
        if (!$column_ready) {
          $DBH->query("ALTER TABLE SentFiles ADD COLUMN hidden_at DATETIME DEFAULT NULL");
          $column_ready = true;
        }
      } catch (PDOException $e) {
        $column_ready = false;
        if ($admin) {
          array_push($warn, "Trash auto-removal is off: cannot add SentFiles.hidden_at (" . $e->getMessage() . ")");
        }
      }
    }
    if (!$column_ready) {
      return;
    }
    // Any code path may change stt; keep hidden_at in step with it.
    sql_update("SentFiles", "hidden_at=NOW()", "stt=0 AND hidden_at IS NULL");
    sql_update("SentFiles", "hidden_at=NULL", "stt=1 AND hidden_at IS NOT NULL");
    $days = intval($trash_retention_days);
    $query = sql_select("SentFiles", "*", "stt=0 AND hidden_at < NOW() - INTERVAL {$days} DAY");
    while ($data = sql_data($query)) {
      remove_file_record($data);
    }
  }
  function trash_ready() {
    global $DBH;
    static $ready = null;
    if ($ready === null) {
      $ready = $DBH->query("SHOW COLUMNS FROM SentFiles LIKE 'hidden_at'")->rowCount() > 0;
    }
    return $ready;
  }
  function parse_ids($str) {
    $ids = array();
    foreach (explode(",", $str) as $id) {
      $id = intval($id);
      if ($id > 0) {
        $ids[] = $id;
      }
    }
    return array_values(array_unique($ids));
  }
  function plural_files($n) {
    return $n == 1 ? "1 file" : "{$n} files";
  }
  // POST files-trash / files-restore / files-purge: comma separated record ids.
  function process_files_bulk() {
    global $msg, $warn, $trash_retention_days;
    $actions = array('files-trash', 'files-restore', 'files-purge');
    foreach ($actions as $action) {
      if (empty($_POST[$action])) {
        continue;
      }
      $done = 0;
      $denied = 0;
      foreach (parse_ids($_POST[$action]) as $id) {
        $data = sql_data(sql_select("SentFiles", "*", "id={$id}"));
        if (!$data) {
          continue;
        }
        if (!is_removable_file($data['tag'])) {
          $denied++;
          continue;
        }
        if ($action == 'files-trash' && intval($data['stt']) == 1) {
          sql_update("SentFiles", "stt=0", "id={$id}");
          if (trash_ready()) {
            sql_update("SentFiles", "hidden_at=NOW()", "id={$id}");
          }
          $done++;
        } else if ($action == 'files-restore' && intval($data['stt']) == 0) {
          sql_update("SentFiles", "stt=1", "id={$id}");
          if (trash_ready()) {
            sql_update("SentFiles", "hidden_at=NULL", "id={$id}");
          }
          $done++;
        } else if ($action == 'files-purge' && intval($data['stt']) == 0) {
          remove_file_record($data);
          $done++;
        }
      }
      if ($done > 0) {
        if ($action == 'files-trash') {
          array_push($msg, plural_files($done) . " moved to the trash. They are deleted permanently after {$trash_retention_days} days.");
        } else if ($action == 'files-restore') {
          array_push($msg, plural_files($done) . " restored.");
        } else {
          array_push($msg, plural_files($done) . " deleted permanently.");
        }
      }
      if ($denied > 0) {
        array_push($warn, plural_files($denied) . " could not be changed: they belong to another user.");
      }
    }
  }
  // POST files-move (comma separated ids) + move-tag: move files to another tag,
  // on disk too (files/<tag>/<code>/<name>). Used by dragging rows onto a tag.
  function process_files_move() {
    if (empty($_POST['files-move']) || !isset($_POST['move-tag'])) {
      return;
    }
    global $msg, $warn;
    $to = safe_str(trim($_POST['move-tag']));
    if ($to === "" || preg_match('#[/\\\\]#', $to) || $to == "." || $to == "..") {
      array_push($warn, "The tag name is invalid.");
      return;
    }
    $moved = 0;
    $denied = 0;
    $conflicts = array();
    $failed = array();
    foreach (parse_ids($_POST['files-move']) as $id) {
      $data = sql_data(sql_select("SentFiles", "*", "id={$id}"));
      if (!$data || $data['tag'] == $to) {
        continue;
      }
      if (!is_removable_file($data['tag'])) {
        $denied++;
        continue;
      }
      $dst_dir = "files/{$to}/{$data['code']}";
      $dst = "{$dst_dir}/{$data['name']}";
      $exists = sql_select("SentFiles", "id", "tag='{$to}' AND code='{$data['code']}' AND name='{$data['name']}'")->rowCount() > 0;
      if ($exists || file_exists($dst)) {
        $conflicts[] = $data['name'];
        continue;
      }
      if (!is_dir($dst_dir)) {
        mkdir($dst_dir, 0755, true);
      }
      if (is_file($data['path']) && !rename($data['path'], $dst)) {
        $failed[] = $data['name'];
        continue;
      }
      // Older duplicate records may share the path; move them along.
      sql_update("SentFiles", "tag='{$to}', path='{$dst}'", "path='{$data['path']}' AND tag='{$data['tag']}'");
      @rmdir(dirname($data['path']));
      $moved++;
    }
    if ($moved > 0) {
      array_push($msg, plural_files($moved) . " moved to {$to}.");
    }
    if ($denied > 0) {
      array_push($warn, plural_files($denied) . " could not be moved: they belong to another user.");
    }
    if (count($conflicts) > 0) {
      array_push($warn, "Not moved, a file with the same name already exists in {$to}: " . implode(", ", $conflicts));
    }
    if (count($failed) > 0) {
      array_push($warn, "Could not move on the server: " . implode(", ", $failed));
    }
  }
  function show_page_number($files_per_page, $file_tag, $files_count) {
    $files_list_page = 1;
    if (!empty($_GET['page'])) {
      $files_list_page = intval($_GET['page']);
    }
    $files_count_start = $files_per_page * ($files_list_page - 1);
    $files_count_end = $files_count_start + $files_per_page;
    if ($files_count_start < 0 || $files_count < $files_count_start) {
      $files_list_page = 1;
      $files_count_start = 0;
      $files_count_end = $files_per_page;
    }
    $files_list_prev_page = $files_list_next_page = $files_list_page;
    $files_list_total_pages = ceil($files_count / $files_per_page);
    if ($files_list_page < $files_list_total_pages) {
      $files_list_next_page = $files_list_page + 1;
    }
    if ($files_list_page > 1) {
      $files_list_prev_page = $files_list_page - 1;
    }
    echo "<p>{$files_list_page}/{$files_list_total_pages}</p>";
    echo "<a class=\"files-list-page-jump\" href=\"".get_temp_full_url('page', $files_list_prev_page)."\">&lt;&lt;&lt; Previous</a>";
    echo "&emsp;";
    echo "<a class=\"files-list-page-jump\" href=\"".get_temp_full_url('page', $files_list_next_page)."\">&gt;&gt;&gt; Next</a>";
    return [$files_count_start, $files_count_end];
  }
  function file_kind_of($ext) {
    global $img_exts;
    if ($ext == "pdf") return "pdf";
    if ($ext == "tex") return "tex";
    if ($ext == "zip") return "zip";
    if (in_array($ext, $img_exts)) return "img";
    return "other";
  }
  function code_to_label($code) {
    if (preg_match('/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})\d{2}$/', $code, $m)) {
      return "{$m[1]}-{$m[2]}-{$m[3]} {$m[4]}:{$m[5]}";
    }
    return $code;
  }
  function show_convert_menu($data) {
    $conversions = get_conversions_for($data);
    if (count($conversions) == 0) {
      return;
    }
    echo "<details class=\"menu\">";
    echo "<summary class=\"btn btn-accent\">Convert</summary>";
    echo "<div class=\"menu-list\">";
    foreach ($conversions as $id => $conv) {
      $hint = $conv['group'] ? "<small>uses every matching file of this upload</small>" : "";
      echo "<button type=\"button\" onclick=\"file_convert({$data['id']}, '{$id}', this)\">{$conv['label']}{$hint}</button>";
    }
    echo "</div>";
    echo "</details>";
  }
  function show_files_list($files_per_page, $show_trash, $file_tag) {
    global $img_exts, $convert_enabled, $trash_retention_days;
    $active_count = sql_select("SentFiles", "id", "stt=1 and tag='{$file_tag}'")->rowCount();
    $trash_count = sql_select("SentFiles", "id", "stt=0 and tag='{$file_tag}'")->rowCount();
    $days = intval($trash_retention_days);
    if ($show_trash) {
      $keys = trash_ready() ? "*, TIMESTAMPDIFF(HOUR, NOW(), hidden_at + INTERVAL {$days} DAY) AS purge_in_hours" : "*";
      $query = sql_select("SentFiles", $keys, "stt=0 and tag='{$file_tag}'", "id DESC");
    } else {
      $query = sql_select("SentFiles", "*", "stt=1 and tag='{$file_tag}'", "id DESC");
    }
    $files_count = $query->rowCount();
    $can_edit = is_removable_file($file_tag);
    $can_convert = $convert_enabled;
    $files_url = get_temp_full_url(null, null, 'trash');
    $trash_url = get_temp_full_url('trash', null, null);
    echo "<section class=\"panel\" data-view=\"" . ($show_trash ? "trash" : "files") . "\">";
    echo "<header class=\"panel-head\">";
    if ($can_edit && $files_count > 0) {
      echo "<input type=\"checkbox\" class=\"select-all\" title=\"Select all\" onchange=\"select_all(this)\">";
    }
    echo "<h1>{$file_tag}</h1>";
    echo "<nav class=\"tabs\">";
    echo "<a class=\"tab" . ($show_trash ? "" : " is-active") . "\" href=\"{$files_url}\">Files <span>{$active_count}</span></a>";
    echo "<a class=\"tab" . ($show_trash ? " is-active" : "") . "\" href=\"{$trash_url}\">Trash <span>{$trash_count}</span></a>";
    echo "</nav>";
    if ($can_edit) {
      echo "<div class=\"bulk-actions\">";
      echo "<span class=\"bulk-count\"></span>";
      if ($show_trash) {
        echo "<button type=\"button\" class=\"btn\" onclick=\"bulk_action('files-restore')\">Restore</button>";
        echo "<button type=\"button\" class=\"btn btn-danger\" onclick=\"bulk_action('files-purge')\">Delete permanently</button>";
      } else {
        echo "<button type=\"button\" class=\"btn btn-danger\" onclick=\"bulk_action('files-trash')\">Move to trash</button>";
      }
      echo "</div>";
    }
    echo "</header>";
    if ($show_trash) {
      echo "<p class=\"panel-note\">Files in the trash are deleted permanently {$days} days after they were moved here.</p>";
    }
    if ($files_count == 0) {
      if ($show_trash) {
        echo "<p class=\"empty\">The trash is empty.</p>";
      } else {
        echo "<p class=\"empty\">No files yet. Drop files anywhere on this page, or use <b>Upload</b>.</p>";
      }
    }
    // Keep the files of one upload (code) together, newest upload first, so a bracket
    // on the left can mark each upload. The query is id DESC, so the first time a code
    // appears is its newest file.
    $by_code = array();
    $pack_counts = array();
    while ($data = sql_data($query)) {
      $by_code[$data['code']][] = $data;
      if ($data['name'] != "{$data['code']}.zip") {
        $pack_counts[$data['code']] = ($pack_counts[$data['code']] ?? 0) + 1;
      }
    }
    $rows = array();
    foreach ($by_code as $code_rows) {
      $n = count($code_rows);
      foreach ($code_rows as $i => $data) {
        $data['rail'] = $n == 1 ? "single" : ($i == 0 ? "start" : ($i == $n - 1 ? "end" : "mid"));
        $data['code_count'] = $n;
        $rows[] = $data;
      }
    }
    echo "<ul class=\"file-list\">";
    foreach ($rows as $data) {
      $zip_name = "{$data['code']}.zip";
      $file_ext = file_ext_of($data['name']);
      $kind = file_kind_of($file_ext);
      $ext_label = $file_ext == "" ? "FILE" : strtoupper($file_ext);
      $date = code_to_label($data['code']);
      if ($can_edit) {
        // Clicking the upload date selects every file of that upload (same code).
        $date = "<button type=\"button\" class=\"code-select\" title=\"Select all files of this upload\" onclick=\"select_code(this)\" onmouseenter=\"code_highlight(this)\" onmouseleave=\"code_highlight(null)\" onfocus=\"code_highlight(this)\" onblur=\"code_highlight(null)\">{$date}</button>";
      }
      $meta = "#{$data['id']} &middot; {$date}";
      if ($show_trash && isset($data['purge_in_hours']) && $data['purge_in_hours'] !== null) {
        $hours = max(0, intval($data['purge_in_hours']));
        $meta .= " &middot; deleted in " . ($hours >= 48 ? floor($hours / 24) . " days" : "{$hours} h");
      }
      $draggable = $can_edit ? " draggable=\"true\" title=\"Drag onto a tag in the sidebar to move\"" : "";
      echo "<li class=\"file-row rail-{$data['rail']}" . ($data['name'] != $zip_name ? " pack-member" : "") . "\" data-code=\"{$data['code']}\" data-id=\"{$data['id']}\"{$draggable}>";
      if ($can_edit) {
        echo "<input type=\"checkbox\" class=\"file-check\" value=\"{$data['id']}\" onclick=\"file_check_click(event, this)\" aria-label=\"Select {$data['name']}\">";
      }
      // Bracket marking one upload: click it to select the whole upload; the toggle on
      // its first row collapses the upload to that row.
      if ($data['rail'] == "single") {
        echo "<span class=\"code-rail\"></span>";
      } else {
        $rail_events = $can_edit ? " onclick=\"select_code(this)\" onmouseenter=\"code_highlight(this)\" onmouseleave=\"code_highlight(null)\" title=\"Select all {$data['code_count']} files of this upload\"" : "";
        echo "<span class=\"code-rail\"{$rail_events}>";
        if ($data['rail'] == "start") {
          $hidden_count = $data['code_count'] - 1;
          echo "<button type=\"button\" class=\"rail-toggle\" onclick=\"event.stopPropagation(); toggle_code(this)\" title=\"Collapse / expand this upload\" data-hidden=\"+{$hidden_count}\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M6 9l6 6 6-6\"/></svg></button>";
        }
        echo "</span>";
      }
      echo "<span class=\"file-badge kind-{$kind}\">{$ext_label}</span>";
      echo "<div class=\"file-main\">";
      // Browsers cannot show tif/heic/eps, so only these get a hover preview.
      $preview = in_array($file_ext, ["png", "jpg", "jpeg", "jfif", "gif", "webp", "bmp", "svg", "avif"]) ? " data-preview=\"/file-uploader/{$data['path']}\"" : "";
      echo "<a class=\"file-name\" href=\"/file-uploader/{$data['path']}\" target=\"_blank\" title=\"{$data['name']}\"{$preview}>{$data['name']}</a>";
      echo "<span class=\"file-meta\">{$meta}</span>";
      echo "</div>";
      echo "<div class=\"file-actions\">";
      if ($show_trash) {
        if ($can_edit) {
          echo "<button type=\"button\" class=\"btn\" onclick=\"files_action('files-restore', [{$data['id']}])\">Restore</button>";
        }
      } else {
        if ($can_convert) {
          show_convert_menu($data);
        }
        if (in_array($file_ext, $img_exts)) {
          echo "<button type=\"button\" class=\"btn\" onclick=\"set_background('/file-uploader/{$data['path']}')\">Set bg</button>";
        } else if ($convert_enabled && $file_ext == "tex") {
          echo "<a class=\"btn\" href=\"/latex-editor/?code={$data['code']}&top_level={$data['name']}\" target=\"_blank\">Editor</a>";
        }
        if (($pack_counts[$data['code']] ?? 0) > 0) {
          $n = $pack_counts[$data['code']];
          echo "<button type=\"button\" class=\"btn pack-btn\" title=\"Zip the " . plural_files($n) . " of this upload (highlighted) into {$zip_name}\" onclick=\"zip('{$data['code']}')\" onmouseenter=\"pack_highlight(this)\" onmouseleave=\"pack_highlight(null)\" onfocus=\"pack_highlight(this)\" onblur=\"pack_highlight(null)\">Pack</button>";
        }
      }
      echo "</div>";
      echo "</li>";
    }
    echo "</ul>";
    echo "</section>";
  }
?>
