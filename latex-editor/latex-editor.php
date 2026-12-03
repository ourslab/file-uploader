<?php
  // Backend of the LaTeX editor. Files live in /file-uploader/files/<tag>/<code>/,
  // where <tag> is the tag of the upload code (same rule as the file uploader).
  //
  //   GET  ?code=&top_level=&api=state            -> JSON project state
  //   POST ?code=&top_level=&api=save  file_name, file_data, rev
  //                                               -> writes the file, compiles, JSON state
  //   POST ?code=&top_level=&api=store file_name, file_data, rev
  //                                               -> writes the file only (sendBeacon on leave)
  //   POST ?code=&top_level=&api=compile          -> compiles, JSON state
  //   save/compile also take engine (one of $tex_engines), remembered for the project.
  function is_removable() {
    global $file_tag, $user_name, $admin;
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
  function editor_file_kind($name) {
    global $img_exts;
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    if (in_array($ext, $img_exts)) {
      return "image";
    }
    if (in_array($ext, ["pdf", "zip", "dvi", "gz", "docx", "xlsx", "pptx"])) {
      return "binary";
    }
    return "text";
  }
  function editor_state($extra=array()) {
    global $code, $file_tag, $top_level, $dir_name;
    $base_url = "/file-uploader/{$dir_name}";
    // The main file may be in a folder ("thesis/main.tex"); its outputs are next to it.
    $folder = top_level_folder();
    $stem = $folder . pathinfo($top_level, PATHINFO_FILENAME);
    $out_name = "{$stem}.out.txt";
    $pdf_name = "{$stem}.pdf";
    $files = array();
    $seen = array();
    $query = sql_select("SentFiles", "*", "code='{$code}' AND tag='{$file_tag}' AND stt=1", "name ASC");
    while ($data = sql_data($query)) {
      if (isset($seen[$data['name']]) || $data['name'] == $out_name) {
        continue;
      }
      $seen[$data['name']] = true;
      $files[] = array(
        "name" => unsafe_str($data['name']),
        "kind" => editor_file_kind($data['name']),
        "url" => "{$base_url}/{$data['name']}",
      );
    }
    $disk = "../file-uploader/{$dir_name}";
    $pdf = null;
    if (is_file("{$disk}/{$pdf_name}")) {
      $pdf = array("url" => "{$base_url}/{$pdf_name}", "mtime" => filemtime("{$disk}/{$pdf_name}"));
    }
    $log = null;
    if (is_file("{$disk}/{$out_name}")) {
      $text = file_get_contents("{$disk}/{$out_name}", false, null, max(0, filesize("{$disk}/{$out_name}") - 400000));
      $log = array("url" => "{$base_url}/{$out_name}", "text" => $text);
    }
    return array_merge(array(
      "code" => $code,
      "tag" => $file_tag,
      "top_level" => unsafe_str($top_level),
      "writable" => is_removable(),
      "files" => $files,
      "engine" => editor_engine(),
      "pdf" => $pdf,
      "log" => $log,
    ), $extra);
  }
  // Write one source file. Each save carries the time of the edit (rev, in ms); a save
  // older than the one already on disk is ignored, so a request that arrives late
  // (e.g. a slow request overtaken by the one sent when leaving the page) cannot put
  // older text back.
  function editor_write($file_name, $file_data, $rev) {
    global $code, $file_tag, $dir_name;
    $disk = "../file-uploader/{$dir_name}";
    if (!is_dir($disk)) {
      mkdir($disk, 0755, true);
    }
    $lock = fopen("{$disk}/.editor-write.lock", "c");
    flock($lock, LOCK_EX);
    $revs_path = "{$disk}/.editor-revs.json";
    $revs = is_file($revs_path) ? json_decode(file_get_contents($revs_path), true) : null;
    if (!is_array($revs)) {
      $revs = array();
    }
    $written = false;
    if ($rev <= 0 || !isset($revs[$file_name]) || $rev >= $revs[$file_name]) {
      if (!is_dir(dirname("{$disk}/{$file_name}"))) {
        mkdir(dirname("{$disk}/{$file_name}"), 0755, true);
      }
      file_put_contents("{$disk}/{$file_name}", $file_data);
      if ($rev > 0) {
        $revs[$file_name] = $rev;
        file_put_contents($revs_path, json_encode($revs));
      }
      $written = true;
    }
    flock($lock, LOCK_UN);
    fclose($lock);
    $file_path = "{$dir_name}/{$file_name}";
    $query = sql_select("SentFiles", "id", "code='{$code}' AND tag='{$file_tag}' AND name='{$file_name}'");
    if ($data = sql_data($query)) {
      sql_update("SentFiles", "stt=1", "id={$data['id']}");
    } else {
      sql_insert("SentFiles", "id,name,path,code,tag,stt", "0,'{$file_name}','{$file_path}','{$code}','{$file_tag}',1");
    }
    return $written;
  }
  // One compile at a time per project: two TeX runs in the same directory would
  // overwrite each other's .aux/.pdf.
  function editor_compile() {
    global $code, $file_tag, $top_level, $dir_name, $img_dir, $img_exts;
    $cwd = getcwd();
    chdir("../file-uploader/{$dir_name}");
    $compile_lock = fopen(".editor-compile.lock", "c");
    flock($compile_lock, LOCK_EX);
    // TeX runs in the folder of the main file.
    $folder = top_level_folder();
    if ($folder !== "") {
      chdir($folder);
    }
    $main = substr($top_level, strlen($folder));
    // Images uploaded next to the main file are referenced as <img_dir>/<name>; link
    // them there during the compile. Only when there is no such folder already: a
    // project uploaded as a folder has its real <img_dir>, which must not be touched.
    $linked_img_dir = !file_exists($img_dir);
    if (!$linked_img_dir && is_dir($img_dir) && !is_link($img_dir)) {
      // Left over from an interrupted compile: nothing but links. Rebuild it.
      $linked_img_dir = true;
      foreach (array_diff(scandir($img_dir), array(".", "..")) as $entry) {
        if (!is_link("{$img_dir}/{$entry}")) {
          $linked_img_dir = false;
          break;
        }
      }
      if ($linked_img_dir) {
        exec("rm -rf " . escapeshellarg($img_dir));
      }
    }
    if ($linked_img_dir) {
      mkdir($img_dir, 0755);
      chdir($img_dir);
      foreach ($img_exts as $ext) {
        if (glob("../*.{$ext}")) {
          exec("ln -sf ../*.{$ext} .");
        }
      }
      chdir("../");
    }
    $started = time();
    $result_code = tex_compile($dir_name . ($folder === "" ? "" : "/" . rtrim($folder, "/")), $main, $code, $file_tag, false, $folder, editor_engine());
    if ($linked_img_dir) {
      exec("rm -rf " . escapeshellarg($img_dir));
    }
    $pdf_name = pathinfo($main, PATHINFO_FILENAME) . ".pdf";
    clearstatcache();
    $pdf_made = is_file($pdf_name) && filemtime($pdf_name) >= $started - 1;
    flock($compile_lock, LOCK_UN);
    fclose($compile_lock);
    chdir($cwd);
    return array("compiled" => true, "error" => $result_code != 0 || !$pdf_made, "pdf_updated" => $pdf_made);
  }
  // Per-project settings, stored next to the files so they work from any browser.
  function editor_settings($update=null) {
    global $dir_name;
    $path = "../file-uploader/{$dir_name}/.editor-settings.json";
    $settings = is_file($path) ? json_decode(file_get_contents($path), true) : null;
    if (!is_array($settings)) {
      $settings = array();
    }
    if ($update !== null) {
      $settings = array_replace_recursive($settings, $update);
      if (is_dir(dirname($path))) {
        file_put_contents($path, json_encode($settings, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
      }
    }
    return $settings;
  }
  // Engine of the main file: chosen in the editor, else its magic comment, else the default.
  function editor_engine() {
    global $top_level, $dir_name, $tex_engines;
    $settings = editor_settings();
    if (isset($settings['engines'][$top_level]) && isset($tex_engines[$settings['engines'][$top_level]])) {
      return $settings['engines'][$top_level];
    }
    return tex_engine_of("../file-uploader/{$dir_name}/{$top_level}");
  }
  // "thesis/" for top_level "thesis/main.tex", "" for a main file at the top.
  function top_level_folder() {
    global $top_level;
    $pos = strrpos($top_level, "/");
    return $pos === false ? "" : substr($top_level, 0, $pos + 1);
  }
  function json_out($data) {
    header("Content-Type: application/json; charset=utf-8");
    header("Cache-Control: no-store");
    // TeX logs are not always valid UTF-8.
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
  }

  $js_init = "";
  $code = "";
  if (!empty($_GET['code'])) {
    $code = safe_str($_GET['code']);
    $query = sql_select("SentFiles", "tag", "code='{$code}'");
    if ($data = sql_data($query)) {
      $file_tag = $data['tag'];
    } else {
      $file_tag = $user_name;
    }
  } else {
    redirect("/", 301);
  }
  if (!empty($_GET['top_level']) && safe_rel_path($_GET['top_level']) !== "") {
    $top_level = safe_rel_path($_GET['top_level']);
  } else {
    redirect("/", 301);
  }
  $img_dir = "fig";
  if (!empty($_GET['img_dir'])) {
    $img_dir = str_replace(array("/", "\\", ".."), "", safe_str($_GET['img_dir']));
  }
  if ($img_dir === "" || $img_dir === ".") {
    $img_dir = "fig";
  }
  $dir_name = "files/{$file_tag}/{$code}";

  $api = isset($_GET['api']) ? $_GET['api'] : "";
  if ($api == "state") {
    json_out(editor_state());
  }
  if ($api == "save" || $api == "compile" || $api == "store") {
    // Finish the save/compile even if the browser goes away (page closed, request
    // aborted); otherwise PHP may stop half way and leave outputs unrecorded.
    ignore_user_abort(true);
    set_time_limit(600);
    if (!is_removable()) {
      json_out(editor_state(array("compiled" => false, "error" => true, "message" => "This project belongs to another user; it is read-only.")));
    }
    $written = null;
    if ($api != "compile" && !empty($_POST['file_name'])) {
      // May be inside a folder of the project ("chapters/intro.tex").
      $file_name = safe_rel_path($_POST['file_name']);
      if ($file_name === "" || $file_name[0] == "." || strpos($file_name, "/.") !== false) {
        json_out(array("error" => true, "message" => "Invalid file name."));
      }
      $file_data = str_replace("\r", "\n", str_replace("\r\n", "\n", $_POST['file_data']));
      $written = editor_write($file_name, $file_data, isset($_POST['rev']) ? intval($_POST['rev']) : 0);
    }
    if ($api != "store" && isset($_POST['engine']) && isset($tex_engines[$_POST['engine']]) && $_POST['engine'] !== editor_engine()) {
      editor_settings(array("engines" => array($top_level => $_POST['engine'])));
    }
    if ($api == "store") {
      // Save only (sent with navigator.sendBeacon when leaving the page): no compile.
      json_out(array("saved" => true, "written" => $written));
    }
    json_out(editor_state(array_merge(editor_compile(), array("written" => $written))));
  }

  $js_flags = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP;
  $js_init .= "editor.code = " . json_encode($code, $js_flags) . ";";
  $js_init .= "editor.tag = " . json_encode($file_tag, $js_flags) . ";";
  $js_init .= "editor.top_level = " . json_encode(unsafe_str($top_level), $js_flags) . ";";
  $js_init .= "editor.img_dir = " . json_encode($img_dir, $js_flags) . ";";
?>
