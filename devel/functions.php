<?php
  function get_full_url() {
    $full_url = get_url()."?";
    foreach($_GET as $key => $val){
      // "ajax" only marks a list-fragment request; links built while answering one
      // (e.g. the Files/Trash tabs) must point at the full page.
      if ($key == "ajax") {
        continue;
      }
      $full_url .= "{$key}={$val}&";
    }
    return $full_url;
  }
  function get_url() {
    global $https_only;
    $request_dir = explode('?', "{$_SERVER['REQUEST_URI']}")[0];
    if ($https_only) {
       return "https://{$_SERVER['HTTP_HOST']}{$request_dir}";
    }
    return "http://{$_SERVER['HTTP_HOST']}{$request_dir}";
  }
  function get_temp_full_url($temp_add_name, $temp_add_value=null, $temp_del_name=null) {
    if (!empty($temp_add_name)) {
      if (isset($_GET[$temp_add_name])) {
        $original_add_value = $_GET[$temp_add_name];
      } else {
        $original_add_value = null;
      }
      $_GET[$temp_add_name] = $temp_add_value;
    }
    if (!empty($temp_del_name)) {
      if (isset($_GET[$temp_del_name])) {
        $original_del_value = $_GET[$temp_del_name];
      } else {
        $original_del_value = null;
      }
      unset($_GET[$temp_del_name]);
    }
    $temp_full_url = get_full_url();
    if (!empty($temp_del_name)) {
      if (!is_null($original_del_value)) {
        $_GET[$temp_del_name] = $original_del_value;
      }
    }
    if (!empty($temp_add_name)) {
      if (is_null($original_add_value)) {
        unset($_GET[$temp_add_name]);
      } else {
        $_GET[$temp_add_name] = $original_add_value;
      }
    }
    return $temp_full_url; 
  }
  function redirect($URL, $status){
    header("Location: $URL", true, $status);
    exit;
  }
  function make_code(){
    $code = "";
    $cand = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for($i = 0; $i < 9; $i++){
      if($i == 3 || $i == 6 || $i == 9){
        $code .= "-";
      }
      $code .= substr($cand, mt_rand(0, 61), 1);
    }
    return $code;
  }
  function safe_str($str){
    $rep = unsafe_str($str);
    $rep = str_replace(' ', '_', $rep);
    $rep = str_replace('&', '&amp;', $rep);
    $rep = str_replace('"', '&quot;', $rep);
    $rep = str_replace('\'', '&apos;', $rep);
    $rep = str_replace('\\', '&#092;', $rep);
    $rep = str_replace('<', '&lt;', $rep);
    $rep = str_replace('>', '&gt;', $rep);
    return $rep;
  }
  // A relative path inside an upload ("dir/sub/name.ext", from a folder upload), made
  // safe segment by segment. Empty, "." and ".." segments are dropped, so the result
  // never leaves the upload directory. Returns "" when nothing is left.
  function safe_rel_path($path) {
    $parts = array();
    foreach (explode("/", str_replace("\\", "/", $path)) as $part) {
      $part = trim($part);
      if ($part === "" || $part === "." || $part === "..") {
        continue;
      }
      $parts[] = safe_str($part);
    }
    return implode("/", array_slice($parts, -32));
  }
  function unsafe_str($str){
    $rep = str_replace('&#092;', '\\', $str);
    $rep = str_replace('&quot;', '"', $rep);
    $rep = str_replace('&apos;', '\'', $rep);
    $rep = str_replace('&lt;', '<', $rep);
    $rep = str_replace('&gt;', '>', $rep);
    $rep = str_replace('&amp;', '&', $rep);
    return $rep;
  }
  function error_page($title="", $init_set="", $init_exec="", $body="") {
    if (empty($title)) {
      $title = "Unknown error occurred";
    }
    if (empty($init_exec)) {
      $init_exec = "alert('Unknown error occurred.');";
      $init_exec .= "setTimeout(() => {location.href = '/';}, 1000);";
    }
    echo "<!DOCTYPE html>";
    echo "<html lang=\"ja\">";
    echo "<head>";
    echo "<title>{$title}</title>";
    echo "<script type=\"text/javascript\">{$init_set}; window.onload = function() { {$init_exec} }</script>";
    echo "</head>";
    echo "<body>{$body}</body>";
    echo "</html>";
    exit;
  }
  function basic_auth($login_hash) {
    header("WWW-Authenticate: Basic realm=\"momiji\"");
    header("HTTP/1.0 401 Unauthorized");
    header("Login-Hash: {$login_hash}");
    unauthorized();
  }
  function unauthorized() {
    $title = "Authentication failed";
    $js_onload = "alert('Authentication failed.');";
    $js_onload .= "setTimeout(() => {location.href = '/';}, 1000);";
    error_page($title, "", $js_onload, "Authentication failed.");
  }
  // Engine for compiling $path (relative to the current directory): $requested when it
  // is a known engine, else a "% !TEX program = lualatex" line near the top of the file
  // (the TeXworks magic comment), else the default (pLaTeX + dvipdfmx).
  function tex_engine_of($path, $requested=null) {
    global $tex_engines, $tex_engine_default;
    if ($requested !== null && isset($tex_engines[$requested])) {
      return $requested;
    }
    $head = is_file($path) ? file_get_contents($path, false, null, 0, 4096) : "";
    if (preg_match('/^\s*%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*([A-Za-z0-9_-]+)/mi', $head, $m)) {
      $name = strtolower($m[1]);
      $aliases = array(
        'platex' => 'platex-dvipdfmx', 'uplatex' => 'uplatex-dvipdfmx', 'ptex2pdf' => 'platex-dvipdfmx',
        'pdftex' => 'pdflatex', 'luatex' => 'lualatex', 'xetex' => 'xelatex',
      );
      if (isset($aliases[$name])) {
        $name = $aliases[$name];
      }
      if (isset($tex_engines[$name])) {
        return $name;
      }
    }
    return $tex_engine_default;
  }
  // $name_prefix: folder of $src inside the upload ("chapter/"), for the record names
  // of the outputs; the compile itself runs in that folder.
  // $engine: one of $tex_engines; null chooses by tex_engine_of().
  function tex_compile($dst_dir, $src, $code, $tag, $remove_src=true, $name_prefix="", $engine=null) {
    $aux = str_replace(".tex", ".aux", $src);
    $dvi = str_replace(".tex", ".dvi", $src);
    $log = str_replace(".tex", ".log", $src);
    $pdf = str_replace(".tex", ".pdf", $src);
    $out = str_replace(".tex", ".out.txt", $src);
    $engine = tex_engine_of($src, $engine);
    exec("sh " . escapeshellarg(dirname(__FILE__) . "/tex2pdf.sh") . " " . escapeshellarg($engine) . " " . escapeshellarg($src), $output, $status);
    if ($remove_src) {
      sql_update("SentFiles", "stt=0", "code='{$code}'");
    }
    exec("rm -rf $aux $dvi $log");
    if (!empty($dst_dir)) {
      exec("cp {$out} /home/nfs1/Nginx/file-uploader/{$dst_dir}/");
      exec("cp {$pdf} /home/nfs1/Nginx/file-uploader/{$dst_dir}/");
    }
    if ($status == 0) {
      $query = sql_select("SentFiles", "*", "name='{$name_prefix}{$out}' AND code='{$code}'");
      if ($query->rowCount() == 0) {
        sql_insert("SentFiles", "id,name,path,code,tag,stt", "0,'{$name_prefix}{$out}','{$dst_dir}/{$out}','{$code}','{$tag}',0");
      }
      $query = sql_select("SentFiles", "*", "name='{$name_prefix}{$pdf}' AND code='{$code}'");
      if ($query->rowCount() == 0) {
        sql_insert("SentFiles", "id,name,path,code,tag,stt", "0,'{$name_prefix}{$pdf}','{$dst_dir}/{$pdf}','{$code}','{$tag}',1");
      }
    } else {
      $query = sql_select("SentFiles", "*", "name='{$name_prefix}{$out}' AND code='{$code}'");
      if ($query->rowCount() == 0) {
        sql_insert("SentFiles", "id,name,path,code,tag,stt", "0,'{$name_prefix}{$out}','{$dst_dir}/{$out}','{$code}','{$tag}',1");
      }
    }
    unset($output);
    exec("grep -e \"No pages of output\" -e \"Emergency stop\" -e \"pt too wide\" {$out}", $output);
    if (count($output)) {
      return 1;
    }
    return 0;
  }
  function tex_compile_recursive($dir, $code, $tag) {
    $contents = scandir("./");
    for ($a = 0; $a < count($contents); $a++) {
      if (is_file($contents[$a])) {
        $file_ext = explode('.', $contents[$a]);
        $file_ext = array_pop($file_ext);
        if($file_ext == "tex"){
          tex_compile($dir, $contents[$a], $code, $tag, FALSE);
        }
      } else if (is_dir($contents[$a])) {
        if ($contents[$a] != '.' && $contents[$a] != '..') {
          chdir("./{$contents[$a]}");
          tex_compile_recursive($dir, $code, $tag);
          chdir("../");
        }
      }
    }
  }
?>
