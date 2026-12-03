<?php
  function channels_list() {
    global $channel;
    echo "<div class=\"sidebar-header\">Slack Archiver</div>";
    echo "<div class=\"channel-list\">";
    $query = sql_select("SlackArchivedData", "channel", "channel='$channel'");
    if ($data = sql_data($query)) {
      echo "<a class=\"channel-item active\" onclick=\"change_channel('{$data['channel']}')\"># {$data['channel']}</a>";
    }
    $query = sql_select("SlackArchivedData", " distinct channel", "channel!='$channel'", "channel DESC");
    while ($data = sql_data($query)) {
      echo "<a class=\"channel-item\" onclick=\"change_channel('{$data['channel']}')\"># {$data['channel']}</a>";
    }
    echo "</div>";
  }
  $slack_users_map = null;
  function replace_user_id($text) {
    global $slack_users_map;
    if ($slack_users_map !== null) {
      foreach($slack_users_map as $uid => $uname){
        $text = str_replace("<@{$uid}>", "@{$uname}", $text);
      }
    }
    return $text;
  }
  // Profile pictures from Slack. users.list needs a token with the users:read scope,
  // stored in ServerConfig as 'slack_token'. The pictures are saved in
  // slack-archiver/icons/ and the list is refreshed at most once a day; without a token
  // (or when Slack cannot be reached) the coloured letter avatars are shown.
  function slack_icons() {
    $dir = dirname(__FILE__) . "/icons";
    $map_path = "{$dir}/icons.json";
    $map = is_file($map_path) ? json_decode(file_get_contents($map_path), true) : null;
    if (!is_array($map) || !isset($map['users'])) {
      $map = array('fetched' => 0, 'sources' => array(), 'users' => array());
    }
    if (time() - intval($map['fetched']) < 86400) {
      return $map['users'];
    }
    $config = sql_data(sql_select("ServerConfig", "*", "name='slack_token'"));
    $token = $config ? trim($config['value']) : "";
    if ($token === "" || (!is_dir($dir) && !@mkdir($dir, 0755, true))) {
      return $map['users'];
    }
    // One refresh at a time; other requests use the current pictures meanwhile.
    $lock = @fopen("{$dir}/.lock", "c");
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
      return $map['users'];
    }
    $context = function($headers) {
      return stream_context_create(array('http' => array('timeout' => 10, 'header' => $headers, 'ignore_errors' => true)));
    };
    $members = array();
    $cursor = "";
    $ok = true;
    for ($page = 0; $page < 50; $page++) {
      $url = "https://slack.com/api/users.list?limit=200" . ($cursor !== "" ? "&cursor=" . urlencode($cursor) : "");
      $res = json_decode(@file_get_contents($url, false, $context("Authorization: Bearer {$token}\r\n")), true);
      if (!is_array($res) || empty($res['ok'])) {
        $ok = false;
        break;
      }
      $members = array_merge($members, $res['members']);
      $cursor = isset($res['response_metadata']['next_cursor']) ? $res['response_metadata']['next_cursor'] : "";
      if ($cursor === "") {
        break;
      }
    }
    if ($ok) {
      $users = array();
      foreach ($members as $member) {
        $id = preg_replace('/[^A-Za-z0-9]/', '', $member['id']);
        $src = isset($member['profile']['image_72']) ? $member['profile']['image_72'] : "";
        if ($id === "" || $src === "") {
          continue;
        }
        $ext = strtolower(pathinfo(parse_url($src, PHP_URL_PATH), PATHINFO_EXTENSION));
        $file = "{$id}." . (in_array($ext, array("png", "jpg", "jpeg", "gif", "webp")) ? $ext : "png");
        if (!isset($map['sources'][$id]) || $map['sources'][$id] !== $src || !is_file("{$dir}/{$file}")) {
          $image = @file_get_contents($src, false, $context(""));
          if ($image === false || strlen($image) == 0) {
            continue;
          }
          file_put_contents("{$dir}/{$file}", $image);
          $map['sources'][$id] = $src;
        }
        $url = "/slack-archiver/icons/{$file}?v=" . substr(md5($src), 0, 8);
        // The archive may name people by any of these, so all of them point to the picture.
        $names = array($id, $member['name'] ?? "", $member['real_name'] ?? "", $member['profile']['real_name'] ?? "", $member['profile']['display_name'] ?? "");
        foreach ($names as $name) {
          if ($name !== "") {
            $users[$name] = $url;
          }
        }
      }
      $map['users'] = $users;
    }
    // After a failure, try again in an hour rather than on every page view.
    $map['fetched'] = $ok ? time() : time() - 86400 + 3600;
    file_put_contents($map_path, json_encode($map, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    flock($lock, LOCK_UN);
    fclose($lock);
    return $map['users'];
  }
  function slack_avatar($user, $user_id, $icons) {
    $url = isset($icons[$user]) ? $icons[$user] : (isset($icons[$user_id]) ? $icons[$user_id] : null);
    if ($url !== null) {
      return "<img class=\"message-avatar\" src=\"{$url}\" alt=\"\" loading=\"lazy\">";
    }
    $letter = mb_substr($user, 0, 1, "UTF-8");
    $color = substr(md5($user), 0, 6);
    return "<div class=\"message-avatar\" style=\"background-color: #{$color};\">{$letter}</div>";
  }
  // Icon for an attachment: a document in the colour of its kind, with a mark for it.
  function file_type_icon($ext) {
    $kinds = array(
      'pdf'     => array('#e5484d', array('pdf')),
      'image'   => array('#12a594', array('jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic', 'tif', 'tiff', 'eps', 'ico')),
      'video'   => array('#8e4ec6', array('mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v', 'wmv')),
      'audio'   => array('#d6409f', array('mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg')),
      'archive' => array('#a18072', array('zip', 'gz', 'tgz', 'tar', '7z', 'rar', 'bz2', 'xz')),
      'sheet'   => array('#2f9e44', array('xls', 'xlsx', 'xlsm', 'csv', 'tsv', 'ods', 'numbers')),
      'slides'  => array('#f76b15', array('ppt', 'pptx', 'key', 'odp')),
      'doc'     => array('#3e63dd', array('doc', 'docx', 'odt', 'rtf', 'pages')),
      'code'    => array('#0090ff', array('tex', 'bib', 'sty', 'cls', 'py', 'js', 'ts', 'c', 'h', 'cpp', 'hpp', 'java', 'm', 'r', 'sh', 'php', 'html', 'css', 'json', 'xml', 'yml', 'yaml', 'ipynb', 'go', 'rs')),
      'text'    => array('#8b8d98', array('txt', 'md', 'log', 'out')),
    );
    $kind = 'other';
    $color = '#8b8d98';
    foreach ($kinds as $name => $info) {
      if (in_array($ext, $info[1])) {
        $kind = $name;
        $color = $info[0];
        break;
      }
    }
    $marks = array(
      'pdf'     => '<path d="M9 13h6M9 16h6M9 19h4"/>',
      'image'   => '<path d="M8.5 19l2.5-3.5 2 2.5 1.5-2 2 3z" fill="#fff" stroke="none"/><circle cx="10" cy="12.5" r="1.2" fill="#fff" stroke="none"/>',
      'video'   => '<path d="M10.5 12.5v6l5-3z" fill="#fff" stroke="none"/>',
      'audio'   => '<path d="M14.5 12v5.2"/><circle cx="12.6" cy="17.6" r="1.8" fill="#fff" stroke="none"/><path d="M14.5 12l2 1"/>',
      'archive' => '<path d="M12 4v2M12 8v2M12 12v2"/><rect x="10.5" y="15" width="3" height="4" rx="0.8"/>',
      'sheet'   => '<path d="M8.5 12.5h7v6.5h-7zM8.5 15.7h7M12 12.5v6.5"/>',
      'slides'  => '<rect x="8.5" y="12.5" width="7" height="5" rx="0.6"/><path d="M12 17.5v2"/>',
      'doc'     => '<path d="M9 12.5h6M9 15h6M9 17.5h6M9 20h3.5"/>',
      'code'    => '<path d="M10.5 13l-2.5 2.5 2.5 2.5M13.5 13l2.5 2.5-2.5 2.5"/>',
      'text'    => '<path d="M9 13h6M9 16h6M9 19h4"/>',
      'other'   => '<path d="M9 14h6M9 17h4"/>',
    );
    return "<svg class=\"message-file-icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\">"
      . "<path d=\"M5.5 2.5h9l5 5v14h-14z\" fill=\"{$color}\"/>"
      . "<path d=\"M14.5 2.5v5h5\" fill=\"rgba(255,255,255,0.35)\"/>"
      . "<g fill=\"none\" stroke=\"#fff\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\">{$marks[$kind]}</g>"
      . "</svg>";
  }
  function render_message($msg, $class, $icons) {
    $user = $msg['user'];
    $user_id = array_search($user, $GLOBALS['slack_users_map'] ?? array(), true);
    $time_stamp = "{$msg['date']}_{$msg['time']}";
    $display_time = substr($msg['time'], 0, 5);
    echo "<div class=\"{$class}\" id=\"{$time_stamp}\">";
    echo "  <div class=\"message-gutter\">" . slack_avatar($user, $user_id === false ? "" : $user_id, $icons) . "</div>";
    echo "  <div class=\"message-content\">";
    echo "    <div class=\"message-header\">";
    echo "      <span class=\"message-name\">{$user}</span>";
    echo "      <span class=\"message-timestamp\"><a href=\"/slack-archiver/#{$time_stamp}\">{$msg['date']} {$display_time}</a></span>";
    echo "    </div>";
    if ($msg['text'] !== "") {
      // Plain text here; quotes, lists, code and links are formatted by slack-archiver.js.
      $text = htmlspecialchars(unsafe_str(replace_user_id($msg['text'])), ENT_QUOTES, "UTF-8");
      echo "    <div class=\"message-text\" data-mrkdwn>{$text}</div>";
    }
    // Attachments sit side by side under the text; long names are shortened, the full
    // name is shown on hover.
    if (count($msg['files']) > 0) {
      echo "    <div class=\"message-files\">";
      $image_extensions = array('jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg');
      foreach ($msg['files'] as $file) {
        $file_url = "/slack-archiver/" . $file['data'];
        $file_name = safe_str($file['name']);
        $ext = strtolower(pathinfo($file_name, PATHINFO_EXTENSION));
        $image = in_array($ext, $image_extensions);
        $class_attr = $image ? "message-file message-file-image" : "message-file";
        $preview = $image ? " data-preview-url=\"{$file_url}\"" : "";
        echo "<a class=\"{$class_attr}\" href=\"{$file_url}\"{$preview} target=\"_blank\" title=\"{$file_name}\">" . file_type_icon($ext) . "<span class=\"message-file-name\">{$file_name}</span></a>";
      }
      echo "    </div>";
    }
    echo "  </div>";
    echo "</div>";
  }
  function messages_list() {
    global $channel, $slack_users_map;
    if ($slack_users_map === null) {
      $slack_users_map = array();
      $query = sql_select("SlackUsers", "distinct user_id,user_name");
      $users = $query->fetchAll(PDO::FETCH_ASSOC);
      foreach($users as $data){
        $slack_users_map[$data['user_id']] = $data['user_name'];
      }
    }
    $icons = slack_icons();
    echo "<div class=\"message-list\">";
    $query = sql_select("SlackArchivedData", "*", "channel='$channel'", "date ASC, time ASC, id ASC");
    $rows = $query->fetchAll(PDO::FETCH_ASSOC);
    // Group the rows into threads so that a parent and its replies stay together
    $threads = array();
    foreach($rows as $row){
      if (!empty($row['thread_ts'])) {
        $thread_key = "thread_{$row['thread_ts']}";
      } else if (!empty($row['ts'])) {
        $thread_key = "thread_{$row['ts']}";
      } else {
        $thread_key = "single_{$row['id']}";
      }
      $threads[$thread_key][] = $row;
    }
    // Newest thread first, by the time of its first message
    usort($threads, function($a, $b){
      $key_a = "{$a[0]['date']} {$a[0]['time']} ".sprintf("%020d", $a[0]['id']);
      $key_b = "{$b[0]['date']} {$b[0]['time']} ".sprintf("%020d", $b[0]['id']);
      return strcmp($key_b, $key_a);
    });
    foreach($threads as $thread_rows){
      // A message with several attachments is stored as one row per file (same ts):
      // put them back together into one message.
      $messages = array();
      foreach($thread_rows as $row){
        $key = !empty($row['ts']) ? "ts:{$row['ts']}|{$row['user']}" : "at:{$row['user']}|{$row['date']}|{$row['time']}";
        $last = count($messages) - 1;
        if ($last < 0 || $messages[$last]['key'] !== $key) {
          $messages[] = array('key' => $key, 'user' => $row['user'], 'date' => $row['date'], 'time' => $row['time'], 'text' => "", 'files' => array());
          $last++;
        }
        $text = trim((string)$row['text']);
        if ($text !== "" && strpos($messages[$last]['text'], $text) === false) {
          $messages[$last]['text'] .= ($messages[$last]['text'] === "" ? "" : "\n") . $text;
        }
        if (!empty($row['name'])) {
          $messages[$last]['files'][] = $row;
        }
      }
      $messages = array_values(array_filter($messages, function($m){
        return $m['text'] !== "" || count($m['files']) > 0;
      }));
      if (count($messages) == 0) {
        continue;
      }
      // Newest first here too: the replies stack up above the message they answer,
      // so a thread grows upwards like the rest of the list.
      $parent = $messages[0];
      $replies = array_reverse(array_slice($messages, 1));
      echo "<div class=\"thread" . (count($replies) > 0 ? " has-replies" : "") . "\">";
      foreach($replies as $i => $reply){
        // The reply right above the parent ends the thread line with an arrow.
        render_message($reply, "message-item reply" . ($i == count($replies) - 1 ? " reply-last" : ""), $icons);
      }
      render_message($parent, "message-item parent", $icons);
      echo "</div>";
    }
    echo "</div>";
  }
  $init_set = "";
  $init_exec = "";
  if(!empty($_GET['channel'])){
    $channel = safe_str($_GET['channel']);
  }else{
    $query = sql_select("SlackArchivedData", "channel,date,time", "", "date DESC, time DESC");
    if($data = sql_data($query)){
      $channel = $data['channel'];
    }
  }
  $init_exec .= "show_background(\"{$background_url}\")\n";
?>
