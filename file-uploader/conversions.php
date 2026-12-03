<?php
  // On-demand file conversions.
  // Uploading never converts anything; users pick a conversion from the files list.
  // Every conversion below is always available.

  // Run a shell command; on failure keep its output so it can be shown in an error popup.
  $conv_errors = array();
  $conv_note = null;
  function sh($cmd) {
    global $conv_errors;
    $output = array();
    exec("{$cmd} 2>&1", $output, $status);
    if ($status != 0) {
      $tail = array_slice($output, -30);
      $conv_errors[] = "$ {$cmd}\n(exit status {$status})\n" . implode("\n", $tail);
      return false;
    }
    return true;
  }
  function tail_of_file($path, $lines=40) {
    if (!is_file($path)) {
      return "";
    }
    $content = file($path, FILE_IGNORE_NEW_LINES);
    return implode("\n", array_slice($content, -$lines));
  }
  function format_mb($bytes) {
    return sprintf("%.1f MB", $bytes / 1024 / 1024);
  }
  // Make an image fit under $image_size_limit_mb (e.g. a WordPress upload limit) while
  // losing as little as possible: lower the JPEG quality step by step first, and only
  // reduce the resolution when even the lowest quality is too large.
  // Opaque images become JPEG; images with transparency stay PNG (lossless, resized if needed).
  // Returns [ok, error, output name or null when no conversion was needed].
  function compress_image_for_upload($src, $stem) {
    global $image_size_limit_mb, $conv_note;
    $limit = intval(floor($image_size_limit_mb * 1024 * 1024 * 0.98));
    $limit_label = "{$image_size_limit_mb} MB";
    $ext = file_ext_of($src);
    if (in_array($ext, ["jpg", "jpeg", "png"]) && filesize($src) <= $limit) {
      $conv_note = "{$src} is already " . format_mb(filesize($src)) . " (limit {$limit_label}); no conversion needed.";
      return [true, null, null];
    }
    $q_src = escapeshellarg("{$src}[0]");
    $opaque = array();
    exec("identify -format '%[opaque]' {$q_src} 2>/dev/null", $opaque);
    $has_alpha = strtolower(trim(implode("", $opaque))) === "false";
    $out_ext = $has_alpha ? "png" : "jpg";
    $dst = "{$stem}.web.{$out_ext}";
    $tmp = "_web_" . getmypid() . ".{$out_ext}";
    $base = "-auto-orient -colorspace sRGB -strip";
    $png_opts = "-define png:compression-level=9 -define png:compression-filter=5";
    $attempts = array();
    if ($has_alpha) {
      foreach ([100, 90, 80, 70, 60, 50, 40, 30] as $scale) {
        $attempts[] = [$scale, null];
      }
    } else {
      foreach ([92, 88, 85, 80, 75, 70] as $quality) {
        $attempts[] = [100, $quality];
      }
      foreach ([90, 80, 70, 60, 50, 40, 30] as $scale) {
        $attempts[] = [$scale, 85];
      }
    }
    foreach ($attempts as [$scale, $quality]) {
      $resize = $scale < 100 ? "-resize {$scale}%" : "";
      $opts = $quality === null ? $png_opts : "-quality {$quality} -sampling-factor 4:2:0 -interlace JPEG";
      if (!sh("convert {$q_src} {$base} {$resize} {$opts} " . escapeshellarg($tmp))) {
        @unlink($tmp);
        return [false, "ImageMagick could not convert the image.", null];
      }
      clearstatcache();
      $size = filesize($tmp);
      if ($size <= $limit) {
        rename($tmp, $dst);
        $how = ($quality === null ? "lossless PNG" : "JPEG quality {$quality}") . ($scale < 100 ? ", resized to {$scale}%" : ", original resolution");
        $conv_note = "{$dst}: " . format_mb(filesize($src)) . " → " . format_mb($size) . " ({$how}).";
        return [true, null, $dst];
      }
    }
    @unlink($tmp);
    return [false, "Could not get the image under {$limit_label}, even at 30% resolution.", null];
  }
  function get_conversions() {
    global $img_exts;
    global $image_size_limit_mb;
    $img_src_exts = array_values(array_diff($img_exts, ["eps"]));
    $img_web_exts = array_values(array_diff($img_exts, ["eps", "gif"]));
    return [
      'tex-pdf'       => ['label' => 'Compile TeX → PDF',         'exts' => ['tex'],        'group' => false],
      'zip-tex'       => ['label' => 'Compile all TeX in ZIP',    'exts' => ['zip'],        'group' => false],
      'pdf-compress'  => ['label' => 'Compress PDF',              'exts' => ['pdf'],        'group' => false],
      'pdf-merge'     => ['label' => 'Merge PDFs of this upload', 'exts' => ['pdf'],        'group' => true],
      'img-web'       => ['label' => "Compress (≤ {$image_size_limit_mb} MB)", 'exts' => $img_web_exts, 'group' => false],
      'img-eps'       => ['label' => 'Convert to EPS',            'exts' => $img_src_exts,  'group' => false],
      'img-resize'    => ['label' => 'Resize (1024px JPG)',       'exts' => $img_src_exts,  'group' => false],
      'img-autolevel' => ['label' => 'Auto level',                'exts' => $img_src_exts,  'group' => false],
      'img-negate'    => ['label' => 'Negate colors',             'exts' => $img_src_exts,  'group' => false],
      'img-color'     => ['label' => 'Color convert',             'exts' => $img_src_exts,  'group' => false],
      'img-merge-pdf' => ['label' => 'Merge images into PDF',     'exts' => $img_src_exts,  'group' => true],
    ];
  }
  function file_ext_of($name) {
    return strtolower(pathinfo($name, PATHINFO_EXTENSION));
  }
  function file_stem_of($name) {
    return pathinfo($name, PATHINFO_FILENAME);
  }
  // Files produced by group conversions must not be fed back into them.
  function is_generated_name($name) {
    return preg_match('/^united_sorted_by_(name|sent)\.pdf$|\.compressed\.pdf$|^images_merged\.pdf$/', $name) === 1;
  }
  // Active source files of an upload (same code) that a group conversion would use.
  function get_group_sources($code, $tag, $exts) {
    $sources = array();
    $query = sql_select("SentFiles", "*", "stt=1 AND code='{$code}' AND tag='{$tag}'", "id ASC");
    while ($data = sql_data($query)) {
      if (in_array(file_ext_of($data['name']), $exts) && !is_generated_name($data['name'])) {
        $sources[] = $data;
      }
    }
    return $sources;
  }
  // Conversions available for one file record (used by the files list).
  function get_conversions_for($data) {
    $ext = file_ext_of($data['name']);
    $result = array();
    foreach (get_conversions() as $id => $conv) {
      if (!in_array($ext, $conv['exts'])) {
        continue;
      }
      if ($conv['group']) {
        if (is_generated_name($data['name'])) {
          continue;
        }
        // The files list calls this for every row, so count sources once per upload.
        static $group_counts = array();
        $key = "{$id}|{$data['code']}|{$data['tag']}";
        if (!isset($group_counts[$key])) {
          $group_counts[$key] = count(get_group_sources($data['code'], $data['tag'], $conv['exts']));
        }
        if ($group_counts[$key] < 2) {
          continue;
        }
      }
      $result[$id] = $conv;
    }
    return $result;
  }
  // Insert a record for a generated file, or revive the existing one.
  // Re-running a conversion overwrites the file, so it must reuse the same record.
  function register_output($dst_dir, $name, $code, $tag, $stt=1) {
    if (!is_file($name)) {
      return false;
    }
    $query = sql_select("SentFiles", "id", "name='{$name}' AND code='{$code}' AND tag='{$tag}'");
    if ($data = sql_data($query)) {
      sql_update("SentFiles", "stt={$stt}", "id={$data['id']}");
    } else {
      sql_insert("SentFiles", "id,name,path,code,tag,stt", "0,'{$name}','{$dst_dir}/{$name}','{$code}','{$tag}',{$stt}");
    }
    return true;
  }
  // Upload directory (files/<tag>/<code>) of a record; names may contain folders.
  function upload_root_of($data) {
    $suffix = "/" . $data['name'];
    if (substr($data['path'], -strlen($suffix)) === $suffix) {
      return substr($data['path'], 0, -strlen($suffix));
    }
    return dirname($data['path']);
  }
  // Runs in the upload directory. Names are relative to it ("fig/a.png"), so the
  // outputs of a file in a folder are written next to it ("fig/a.web.jpg").
  function run_conversion($conv_id, $data) {
    $dst_dir = upload_root_of($data);
    $code = $data['code'];
    $tag = $data['tag'];
    $src = $data['name'];
    $folder = dirname($src) == "." ? "" : dirname($src) . "/";
    $stem = $folder . file_stem_of($src);
    $q_src = escapeshellarg($src);
    $outputs = array();
    switch ($conv_id) {
      case 'tex-pdf':
        // TeX resolves \input and images from the folder of the .tex file.
        $cwd = getcwd();
        if ($folder !== "") {
          chdir($folder);
        }
        $local_stem = file_stem_of($src);
        $started = time();
        $problem = tex_compile($dst_dir . ($folder === "" ? "" : "/" . rtrim($folder, "/")), substr($src, strlen($folder)), $code, $tag, false, $folder) != 0;
        clearstatcache();
        $pdf_made = is_file("{$local_stem}.pdf") && filemtime("{$local_stem}.pdf") >= $started - 1;
        $log_tail = tail_of_file("{$local_stem}.out.txt");
        chdir($cwd);
        if (!$pdf_made) {
          global $conv_errors;
          $conv_errors[] = "TeX log ({$stem}.out.txt):\n" . $log_tail;
          return [false, "TeX compile failed."];
        }
        if ($problem) {
          global $warn;
          array_push($warn, "{$stem}.pdf was compiled with warnings. See {$stem}.out.txt.");
        }
        return [true, null];
      case 'zip-tex':
        $temp = "_temp_" . getmypid();
        exec("rm -rf " . escapeshellarg($temp));
        mkdir($temp, 0755);
        sh("unzip -o -d " . escapeshellarg($temp) . " {$q_src}");
        chdir($temp);
        tex_compile_recursive($dst_dir, $code, $tag);
        chdir("../");
        exec("rm -rf " . escapeshellarg($temp));
        global $conv_errors;
        if (count($conv_errors) > 0) {
          return [false, "Could not extract the ZIP file."];
        }
        return [true, null];
      case 'pdf-compress':
        $dst = "{$stem}.compressed.pdf";
        sh("gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.4 -dPDFSETTINGS=/ebook -dNOPAUSE -dQUIET -dBATCH -sOutputFile=" . escapeshellarg($dst) . " {$q_src}");
        $outputs[] = $dst;
        break;
      case 'img-web':
        [$ok, $error, $dst] = compress_image_for_upload($src, $stem);
        if (!$ok) {
          return [false, $error];
        }
        if ($dst === null) {
          return [true, null];
        }
        $outputs[] = $dst;
        break;
      case 'img-eps':
        $dst = "{$stem}.eps";
        sh("convert {$q_src} " . escapeshellarg($dst));
        $outputs[] = $dst;
        break;
      case 'img-resize':
        $dst = "{$stem}.resized.jpg";
        sh("convert {$q_src} -resize 1024x " . escapeshellarg($dst));
        $outputs[] = $dst;
        break;
      case 'img-autolevel':
        $dst = "{$stem}.auto-level.png";
        sh("convert {$q_src} -auto-level " . escapeshellarg($dst));
        $outputs[] = $dst;
        break;
      case 'img-negate':
        $dst = "{$stem}.negate.png";
        sh("convert {$q_src} -negate " . escapeshellarg($dst));
        $outputs[] = $dst;
        break;
      case 'img-color':
        $dst = "{$stem}.color-convert.png";
        $q_dst = escapeshellarg($dst);
        sh("convert -fuzz 10% -fill \"#33ff33\" -opaque \"#00ff00\" {$q_src} {$q_dst}");
        sh("convert -fuzz 10% -fill \"#0378ed\" -opaque \"#0000ff\" {$q_dst} {$q_dst}");
        $outputs[] = $dst;
        break;
      case 'pdf-merge':
        $conv = get_conversions()[$conv_id];
        $sources = get_group_sources($code, $tag, $conv['exts']);
        if (count($sources) < 2) {
          return [false, "At least two PDFs are needed to merge."];
        }
        $resized_by_sent = array();
        $resized_by_name = array();
        foreach ($sources as $i => $s) {
          $resized = "_merge_{$i}.resized.pdf";
          sh("pdfjam --paper a4paper --no-landscape --fitpaper false --outfile " . escapeshellarg($resized) . " " . escapeshellarg($s['name']));
          $resized_by_sent[] = escapeshellarg($resized);
          $resized_by_name[$s['name']] = escapeshellarg($resized);
        }
        ksort($resized_by_name, SORT_STRING);
        sh("pdfjam --paper a4paper --no-landscape --fitpaper false --outfile united_sorted_by_name.pdf " . implode(" ", $resized_by_name));
        sh("pdfjam --paper a4paper --no-landscape --fitpaper false --outfile united_sorted_by_sent.pdf " . implode(" ", $resized_by_sent));
        exec("rm -f " . implode(" ", $resized_by_sent));
        $outputs[] = "united_sorted_by_name.pdf";
        $outputs[] = "united_sorted_by_sent.pdf";
        break;
      case 'img-merge-pdf':
        $conv = get_conversions()[$conv_id];
        $sources = get_group_sources($code, $tag, $conv['exts']);
        if (count($sources) < 2) {
          return [false, "At least two images are needed to merge."];
        }
        $pages = array();
        foreach ($sources as $i => $s) {
          $page = "_page_{$i}.resized.pdf";
          sh("convert " . escapeshellarg($s['name']) . " -density 300 -units pixelsperinch -resize 3840x " . escapeshellarg($page));
          $pages[] = escapeshellarg($page);
        }
        sh("convert " . implode(" ", $pages) . " images_merged.pdf");
        exec("rm -f " . implode(" ", $pages));
        $outputs[] = "images_merged.pdf";
        break;
      default:
        return [false, "Unknown conversion."];
    }
    $failed = array();
    foreach ($outputs as $out) {
      if (!register_output($dst_dir, $out, $code, $tag)) {
        $failed[] = $out;
      }
    }
    if (count($failed) > 0) {
      return [false, "Conversion failed: " . implode(", ", $failed)];
    }
    global $conv_errors;
    if (count($conv_errors) > 0) {
      return [false, "Conversion finished with errors."];
    }
    return [true, null];
  }
  function process_files_convert() {
    if (empty($_POST['convert']) || empty($_POST['convert-file'])) {
      return;
    }
    global $msg, $warn, $error_popups, $conv_errors, $conv_note, $convert_enabled;
    $conv_id = $_POST['convert'];
    $file_id = intval($_POST['convert-file']);
    if (!$convert_enabled) {
      array_push($warn, "File conversion is disabled.");
      return;
    }
    $data = sql_data(sql_select("SentFiles", "*", "id={$file_id}"));
    if (!$data) {
      array_push($warn, "The file is not found.");
      return;
    }
    // Files in other users' tags may be converted too; the outputs then cannot be removed
    // by this user, just like uploads there (the client asks for confirmation first).
    $available = get_conversions_for($data);
    if (!isset($available[$conv_id])) {
      array_push($warn, "This conversion is not available for the file.");
      return;
    }
    if (!is_file($data['path'])) {
      array_push($warn, "The source file is missing on the server.");
      return;
    }
    $cwd = getcwd();
    chdir(upload_root_of($data));
    [$ok, $error] = run_conversion($conv_id, $data);
    chdir($cwd);
    if ($ok) {
      array_push($msg, $conv_note ? $conv_note : "{$available[$conv_id]['label']}: done.");
    } else {
      array_push($warn, $error);
      array_push($error_popups, ["{$available[$conv_id]['label']} — {$data['name']}: {$error}", implode("\n\n", $conv_errors)]);
    }
  }
?>
