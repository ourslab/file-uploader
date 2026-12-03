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
  // that the files list shows in that upload's group.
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
    // Group rows by upload (code). Groups are ordered by their newest file.
    $groups = array();
    while ($data = sql_data($query)) {
      $groups[$data['code']][] = $data;
    }
    echo "<ul class=\"file-list\">";
    foreach ($groups as $group_code => $rows) {
      $zip_name = "{$group_code}.zip";
      $pack_count = 0;
      foreach ($rows as $data) {
        if ($data['name'] != $zip_name) {
          $pack_count++;
        }
      }
      echo "<li class=\"file-group\">";
      echo "<div class=\"group-head\">";
      if ($can_edit) {
        echo "<input type=\"checkbox\" class=\"group-check\" title=\"Select this upload\" onchange=\"group_check(this)\">";
      }
      echo "<span class=\"group-title\">" . code_to_label($group_code) . "</span>";
      echo "<span class=\"group-count\">" . plural_files(count($rows)) . "</span>";
      if (!$show_trash && $pack_count > 0) {
        echo "<button type=\"button\" class=\"btn btn-small group-pack\" title=\"Zip the highlighted files into {$zip_name}\" onclick=\"zip('{$group_code}')\">Pack " . plural_files($pack_count) . " into ZIP</button>";
      }
      echo "</div>";
      echo "<ul class=\"group-rows\">";
      foreach ($rows as $data) {
        $file_ext = file_ext_of($data['name']);
        $kind = file_kind_of($file_ext);
        $ext_label = $file_ext == "" ? "FILE" : strtoupper($file_ext);
        $meta = "#{$data['id']}";
        if ($show_trash && isset($data['purge_in_hours']) && $data['purge_in_hours'] !== null) {
          $hours = max(0, intval($data['purge_in_hours']));
          $meta .= " &middot; deleted in " . ($hours >= 48 ? floor($hours / 24) . " days" : "{$hours} h");
        }
        echo "<li class=\"file-row" . ($data['name'] != $zip_name ? " pack-member" : "") . "\">";
        if ($can_edit) {
          echo "<input type=\"checkbox\" class=\"file-check\" value=\"{$data['id']}\" onclick=\"file_check_click(event, this)\" aria-label=\"Select {$data['name']}\">";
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
        }
        echo "</div>";
        echo "</li>";
      }
      echo "</ul>";
      echo "</li>";
    }
    echo "</ul>";
    echo "</section>";
  }
?>
