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
    if ($query->rowCount() == 0) {
      if (is_file($data['path'])) {
        unlink($data['path']);
      }
      prune_upload_dir($data['path']);
    }
  }
  // Files the LaTeX editor keeps in an upload directory. They do not keep an otherwise
  // empty upload alive.
  function is_internal_upload_file($name) {
    return preg_match('/^\.editor-(write\.lock|compile\.lock|revs\.json|settings\.json)$/', $name) === 1;
  }
  // Remove empty folders below $dir (bottom up); returns whether $dir is empty now.
  // Symbolic links are left alone and not followed.
  function remove_empty_dirs($dir) {
    $empty = true;
    foreach (array_diff(scandir($dir), array(".", "..")) as $entry) {
      $path = "{$dir}/{$entry}";
      if (is_dir($path) && !is_link($path) && remove_empty_dirs($path) && @rmdir($path)) {
        continue;
      }
      $empty = false;
    }
    return $empty;
  }
  // After a file of an upload (files/<tag>/<code>/...) is deleted or moved away: remove
  // the folders it left empty, and the upload directory itself once nothing but the
  // editor's internal files is left in it.
  function prune_upload_dir($file_path) {
    $parts = explode("/", $file_path);
    if (count($parts) < 4 || $parts[0] !== "files" || in_array("..", $parts) || in_array("", $parts)) {
      return;
    }
    $root = implode("/", array_slice($parts, 0, 3));
    if (!is_dir($root) || is_link($root)) {
      return;
    }
    remove_empty_dirs($root);
    $left = array_diff(scandir($root), array(".", ".."));
    foreach ($left as $entry) {
      if (!is_internal_upload_file($entry) || !is_file("{$root}/{$entry}")) {
        return;
      }
    }
    foreach ($left as $entry) {
      unlink("{$root}/{$entry}");
    }
    @rmdir($root);
  }
  // POST files-pack (comma separated ids): zip the selected files, whatever upload
  // they belong to, into packed_<date>.zip as a new upload of the current tag.
  function process_files_pack($file_tag) {
    if (empty($_POST['files-pack'])) {
      return;
    }
    global $msg, $warn, $error_popups, $conv_errors;
    $members = array();
    foreach (parse_ids($_POST['files-pack']) as $id) {
      $data = sql_data(sql_select("SentFiles", "*", "id={$id}"));
      if ($data && is_file($data['path'])) {
        $members[] = $data;
      }
    }
    if (count($members) == 0) {
      array_push($warn, "None of the selected files exist on the server.");
      return;
    }
    while (1) {
      $code = date("YmdHis");
      if (sql_select("SentFiles", "id", "code='{$code}'")->rowCount() == 0) {
        break;
      }
      sleep(1);
    }
    $dst_dir = "files/{$file_tag}/{$code}";
    $zip_name = "packed_{$code}.zip";
    mkdir($dst_dir, 0755, true);
    // Link the files into a staging directory under unique names, so files with the
    // same name from different uploads do not collide inside the ZIP.
    $stage = "{$dst_dir}/_pack";
    mkdir($stage, 0755);
    // Files from folder uploads keep their folders inside the ZIP.
    $used = array();
    foreach ($members as $data) {
      $name = $data['name'];
      $dir = dirname($name) == "." ? "" : dirname($name) . "/";
      $stem = file_stem_of($name);
      $ext = pathinfo($name, PATHINFO_EXTENSION);
      for ($i = 2; isset($used[$name]); $i++) {
        $name = $ext === "" ? "{$dir}{$stem} ({$i})" : "{$dir}{$stem} ({$i}).{$ext}";
      }
      $used[$name] = true;
      if ($dir !== "" && !is_dir("{$stage}/{$dir}")) {
        mkdir("{$stage}/{$dir}", 0755, true);
      }
      symlink(realpath($data['path']), "{$stage}/{$name}");
    }
    $cwd = getcwd();
    chdir($stage);
    $conv_errors = array();
    $ok = sh("zip -q " . escapeshellarg("../{$zip_name}") . " " . implode(" ", array_map('escapeshellarg', array_keys($used))));
    chdir($cwd);
    exec("rm -rf " . escapeshellarg($stage));
    if ($ok) {
      chdir($dst_dir);
      register_output($dst_dir, $zip_name, $code, $file_tag);
      chdir($cwd);
      array_push($msg, "Packed " . plural_files(count($members)) . " into {$zip_name}.");
    } else {
      @rmdir($dst_dir);
      array_push($warn, "Pack failed.");
      array_push($error_popups, ["Pack failed: {$zip_name}", implode("\n\n", $conv_errors)]);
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
      // Files added to an existing upload go where its files are.
      $dst_dir = "files/{$file_tag}/{$code}";
      if ($data = sql_data(sql_select("SentFiles", "id,name,path", "code='{$code}' AND tag='{$file_tag}'", "id", "1"))) {
        $dst_dir = upload_root_of($data);
      }
      if (is_dir($dst_dir) == false) {
        mkdir($dst_dir, 0755, true);
      }
      $files_count = 0;
      $upload_errors = array();
      // paths[] (same order as files[]) carries the path inside a dropped or chosen
      // folder, e.g. "report/fig/a.png"; the folders are recreated under the upload.
      $paths = isset($_POST['paths']) && is_array($_POST['paths']) ? $_POST['paths'] : array();
      for ($a = 0; $a < count($_FILES['files']['name']); $a++) {
        $temp_path = $_FILES['files']['tmp_name'][$a];
        $file_name = safe_str($_FILES['files']['name'][$a]);
        if (isset($paths[$a])) {
          $rel = safe_rel_path($paths[$a]);
          if ($rel !== "") {
            $file_name = $rel;
          }
        }
        if (is_uploaded_file($temp_path) == false) {
          $upload_errors[] = "{$file_name}: upload error code {$_FILES['files']['error'][$a]}";
          continue;
        }
        $file_ext = explode('.', $file_name);
        $file_ext = array_pop($file_ext);
        if ($file_ext == "php") {
          $file_name .= ".txt";
        }
        $file_path = "{$dst_dir}/{$file_name}";
        if (!is_dir(dirname($file_path)) && !@mkdir(dirname($file_path), 0755, true)) {
          $upload_errors[] = "{$file_name}: could not create the folder (a file with the same name exists?)";
          continue;
        }
        if (is_dir($file_path) || !move_uploaded_file($temp_path, $file_path)) {
          $upload_errors[] = "{$file_name}: could not be saved on the server";
          continue;
        }
        $files_count += 1;
        $query = sql_select("SentFiles", "id", "name='{$file_name}' and code='{$code}'");
        if ($data = sql_data($query)) {
          sql_update("SentFiles", "stt=1", "id={$data['id']}");
        } else {
          sql_insert("SentFiles", "id,name,path,code,tag,stt", "0,'$file_name','$file_path','$code','$file_tag',1");
        }
      }
      global $upload_code;
      $upload_code = $code;
      if (count($upload_errors) > 0) {
        global $error_popups;
        array_push($error_popups, ["Some files could not be uploaded", implode("\n", $upload_errors) . "\n\n(1: too large for upload_max_filesize, 2: too large for the form, 3: partial upload, 4: no file, 6: no temp dir, 7: cannot write to disk)"]);
      }
      // A large folder is sent in several requests (upload-final=0 until the last one).
      if (isset($_POST['upload-final']) && $_POST['upload-final'] === "0" && $files_count > 0) {
        return;
      }
      if (!empty($_POST['upload-total']) && intval($_POST['upload-total']) > 1) {
        global $msg;
        array_push($msg, plural_files(intval($_POST['upload-total'])) . " uploaded.");
      } else if ($files_count == 0) {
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
      if (!is_dir(dirname($dst))) {
        mkdir(dirname($dst), 0755, true);
      }
      if (is_file($data['path']) && !rename($data['path'], $dst)) {
        $failed[] = $data['name'];
        continue;
      }
      // Older duplicate records may share the path; move them along.
      sql_update("SentFiles", "tag='{$to}', path='{$dst}'", "path='{$data['path']}' AND tag='{$data['tag']}'");
      prune_upload_dir($data['path']);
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
  // Rows of one upload as a tree: names from folder uploads contain "/" ("fig/a.png").
  // Folders come first (natural order), then files; at the top level files keep the
  // upload order. A chain of folders that only contain one folder is one row ("a/b/c").
  function file_tree_rows($records) {
    $root = array('dirs' => array(), 'files' => array(), 'ids' => array());
    foreach ($records as $data) {
      $parts = explode("/", $data['name']);
      $data['base'] = array_pop($parts);
      $node = &$root;
      foreach ($parts as $part) {
        $part = (string)$part;
        if (!isset($node['dirs'][$part])) {
          $node['dirs'][$part] = array('dirs' => array(), 'files' => array(), 'ids' => array());
        }
        $node = &$node['dirs'][$part];
        $node['ids'][] = $data['id'];
      }
      $node['files'][] = $data;
      unset($node);
    }
    $rows = array();
    file_tree_emit($root, "", 0, $rows);
    foreach ($rows as &$row) {
      if ($row['type'] == "folder") {
        $row['code'] = $records[0]['code'];
      }
    }
    unset($row);
    return $rows;
  }
  function file_tree_emit($node, $path, $depth, &$rows) {
    $dirs = $node['dirs'];
    uksort($dirs, function($a, $b) { return strnatcasecmp((string)$a, (string)$b); });
    foreach ($dirs as $name => $child) {
      $label = (string)$name;
      $full = $path === "" ? $label : "{$path}/{$label}";
      while (count($child['files']) == 0 && count($child['dirs']) == 1) {
        $keys = array_keys($child['dirs']);
        $label .= "/{$keys[0]}";
        $full .= "/{$keys[0]}";
        $child = $child['dirs'][$keys[0]];
      }
      $rows[] = array('type' => "folder", 'folder' => $full, 'dir' => $path, 'label' => $label, 'depth' => $depth, 'ids' => $child['ids']);
      file_tree_emit($child, $full, $depth + 1, $rows);
    }
    $files = $node['files'];
    if ($depth > 0) {
      usort($files, function($a, $b) { return strnatcasecmp($a['base'], $b['base']); });
    }
    foreach ($files as $data) {
      $data['type'] = "file";
      $data['dir'] = $path;
      $data['depth'] = $depth;
      $rows[] = $data;
    }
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
    if ($files_count > 0) {
      // Filter by name (file-uploader.js: set_file_filter). "/" focuses it.
      echo "<label class=\"file-filter\">";
      echo "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"M20 20l-4-4\"/></svg>";
      echo "<input type=\"search\" id=\"file-filter\" placeholder=\"Filter by name\" autocomplete=\"off\" spellcheck=\"false\" aria-label=\"Filter files by name\" oninput=\"set_file_filter(this.value)\" onkeydown=\"file_filter_key(event)\">";
      echo "<span class=\"file-filter-count\" aria-live=\"polite\"></span>";
      echo "<kbd title=\"Press / to search\">/</kbd>";
      echo "</label>";
    }
    if ($can_edit) {
      echo "<div class=\"bulk-actions\">";
      echo "<span class=\"bulk-count\"></span>";
      if ($show_trash) {
        echo "<button type=\"button\" class=\"btn\" onclick=\"bulk_action('files-restore')\">Restore</button>";
        echo "<button type=\"button\" class=\"btn btn-danger\" onclick=\"bulk_action('files-purge')\">Delete permanently</button>";
      } else {
        echo "<button type=\"button\" class=\"btn\" title=\"Zip the selected files into one ZIP\" onclick=\"bulk_action('files-pack')\">Pack</button>";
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
        echo "<p class=\"empty\">No files yet. Drop files anywhere on this page, paste with <kbd>Ctrl</kbd>+<kbd>V</kbd>, or use <b>Upload</b>.</p>";
      }
    }
    // Keep the files of one upload (code) together, newest upload first, so a bracket
    // on the left can mark each upload. The query is id DESC, so the first time a code
    // appears is its newest file. Files from folder uploads are shown as a tree.
    $by_code = array();
    while ($data = sql_data($query)) {
      $by_code[$data['code']][] = $data;
    }
    $rows = array();
    foreach ($by_code as $code_files) {
      $group = file_tree_rows($code_files);
      $n = count($group);
      // Files the collapsed upload hides: all but the first row (or its folder).
      $first = $group[0];
      $hidden_count = count($code_files) - ($first['type'] == "folder" ? count($first['ids']) : 1);
      foreach ($group as $i => $row) {
        $row['rail'] = $n == 1 ? "single" : ($i == 0 ? "start" : ($i == $n - 1 ? "end" : "mid"));
        $row['first'] = $i == 0;
        $row['code_count'] = count($code_files);
        $row['hidden_count'] = $hidden_count;
        $rows[] = $row;
      }
    }
    echo "<ul class=\"file-list\">";
    foreach ($rows as $data) {
      $depth = intval($data['depth']);
      $dir_attr = htmlspecialchars($data['dir'], ENT_QUOTES);
      $classes = "file-row rail-{$data['rail']}" . ($data['first'] ? " code-first" : "") . ($data['type'] == "folder" ? " folder-row" : "");
      $date = code_to_label($data['code']);
      if ($can_edit) {
        // Clicking the upload date selects every file of that upload (same code).
        $date = "<button type=\"button\" class=\"code-select\" title=\"Select all files of this upload\" onclick=\"select_code(this)\" onmouseenter=\"code_highlight(this)\" onmouseleave=\"code_highlight(null)\" onfocus=\"code_highlight(this)\" onblur=\"code_highlight(null)\">{$date}</button>";
      }
      if ($data['type'] == "folder") {
        $folder_attr = htmlspecialchars($data['folder'], ENT_QUOTES);
        $ids = implode(",", $data['ids']);
        $draggable = $can_edit ? " draggable=\"true\" title=\"Drag onto a tag in the sidebar to move the folder\"" : "";
        echo "<li class=\"{$classes}\" style=\"--depth:{$depth}\" data-code=\"{$data['code']}\" data-dir=\"{$dir_attr}\" data-folder=\"{$folder_attr}\" data-ids=\"{$ids}\"{$draggable}>";
        if ($can_edit) {
          echo "<input type=\"checkbox\" class=\"folder-check\" onclick=\"folder_check_click(event, this)\" aria-label=\"Select the folder {$data['label']}\">";
        }
      } else {
        $draggable = $can_edit ? " draggable=\"true\" title=\"Drag onto a tag in the sidebar to move\"" : "";
        echo "<li class=\"{$classes}\" style=\"--depth:{$depth}\" data-code=\"{$data['code']}\" data-dir=\"{$dir_attr}\" data-id=\"{$data['id']}\" data-name=\"{$data['name']}\"{$draggable}>";
        if ($can_edit) {
          echo "<input type=\"checkbox\" class=\"file-check\" value=\"{$data['id']}\" onclick=\"file_check_click(event, this)\" aria-label=\"Select {$data['name']}\">";
        }
      }
      // Bracket marking one upload: click it to select the whole upload; the toggle on
      // its first row collapses the upload to that row. (Rail classes are updated by the
      // script when folders are opened or closed.)
      $rail_events = $can_edit ? " onclick=\"select_code(this)\" onmouseenter=\"code_highlight(this)\" onmouseleave=\"code_highlight(null)\" title=\"Select all {$data['code_count']} files of this upload\"" : "";
      echo "<span class=\"code-rail\"{$rail_events}>";
      if ($data['first'] && $data['hidden_count'] > 0) {
        echo "<button type=\"button\" class=\"rail-toggle\" onclick=\"event.stopPropagation(); toggle_code(this)\" title=\"Collapse / expand this upload\" data-hidden=\"+{$data['hidden_count']}\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M6 9l6 6 6-6\"/></svg></button>";
      }
      echo "</span>";
      if ($depth > 0) {
        echo "<span class=\"tree-indent\" aria-hidden=\"true\"></span>";
      }
      if ($data['type'] == "folder") {
        $count = count($data['ids']);
        $meta = plural_files($count) . " &middot; {$date}";
        if ($data['dir'] !== "") {
          // Where this folder is, for trees deeper than the indentation can show.
          $meta = "in {$data['dir']} &middot; {$meta}";
        }
        echo "<button type=\"button\" class=\"file-badge kind-dir folder-toggle\" onclick=\"toggle_folder(this, event)\" title=\"Open / close (Alt+click: with all subfolders)\">";
        echo "<svg class=\"chevron\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M9 6l6 6-6 6\"/></svg>";
        echo "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\"/></svg>";
        echo "</button>";
        echo "<div class=\"file-main\">";
        echo "<button type=\"button\" class=\"file-name folder-name\" onclick=\"toggle_folder(this, event)\" title=\"{$data['folder']}/\">{$data['label']}/</button>";
        echo "<span class=\"file-meta\">{$meta}</span>";
        echo "</div>";
        echo "<div class=\"file-actions\">";
        if ($show_trash && $can_edit) {
          echo "<button type=\"button\" class=\"btn\" onclick=\"files_action('files-restore', [{$ids}])\">Restore</button>";
        }
        echo "</div>";
        echo "</li>";
        continue;
      }
      $file_ext = file_ext_of($data['name']);
      $kind = file_kind_of($file_ext);
      $ext_label = $file_ext == "" ? "FILE" : strtoupper($file_ext);
      $meta = "#{$data['id']} &middot; {$date}";
      if ($show_trash && isset($data['purge_in_hours']) && $data['purge_in_hours'] !== null) {
        $hours = max(0, intval($data['purge_in_hours']));
        $meta .= " &middot; deleted in " . ($hours >= 48 ? floor($hours / 24) . " days" : "{$hours} h");
      }
      echo "<span class=\"file-badge kind-{$kind}\">{$ext_label}</span>";
      echo "<div class=\"file-main\">";
      // Browsers cannot show tif/heic/eps, so only these get a hover preview.
      $preview = in_array($file_ext, ["png", "jpg", "jpeg", "jfif", "gif", "webp", "bmp", "svg", "avif"]) ? " data-preview=\"/file-uploader/{$data['path']}\"" : "";
      echo "<a class=\"file-name\" href=\"/file-uploader/{$data['path']}\" target=\"_blank\" title=\"{$data['name']}\"{$preview}>{$data['base']}</a>";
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
    echo "</section>";
  }
?>
