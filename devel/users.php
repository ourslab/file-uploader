<?php
  // Who is this? Users are identified by their user name only (it is also their tag).
  //   1. A browser token (cookie, one per browser) bound to a user name.
  //   2. Without one: the user name last used from this IP address. The browser's token
  //      is then bound to that name, so it keeps it even when others share the address.
  //   3. Neither: treated as "public" internally, and asked to set a name ($user_unset).
  // Several tokens (browsers) can belong to one user name.
  $user_ip = !empty($_SERVER['HTTP_X_REAL_IP']) ? $_SERVER['HTTP_X_REAL_IP'] : $_SERVER['REMOTE_ADDR'];
  $user_ip = preg_replace('/[^0-9A-Fa-f.:]/', '', $user_ip);
  $user_id = -1;
  $user_name = "public";
  $user_unset = true;

  // The table of browser tokens is created when it is missing. Only a hash of each
  // token is stored.
  function user_tokens_table() {
    global $DBH;
    $DBH->query("CREATE TABLE IF NOT EXISTS `UserTokens` (
      `id` int NOT NULL AUTO_INCREMENT,
      `token_hash` char(64) NOT NULL,
      `user_id` int NOT NULL,
      `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
      `last_used` datetime DEFAULT CURRENT_TIMESTAMP,
      `last_ip` text CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci,
      PRIMARY KEY (`id`),
      UNIQUE KEY `token_hash` (`token_hash`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci");
  }
  function user_token_row($hash) {
    try {
      return sql_data(sql_select("UserTokens", "*", "token_hash='{$hash}'"));
    } catch (PDOException $e) {
      user_tokens_table();
      return false;
    }
  }
  // Bind this browser's token to a user ID (insert or update).
  function user_token_bind($hash, $id) {
    global $user_ip;
    if (user_token_row($hash)) {
      sql_update("UserTokens", "user_id={$id},last_used=NOW(),last_ip='{$user_ip}'", "token_hash='{$hash}'");
    } else {
      sql_insert("UserTokens", "token_hash,user_id,last_ip", "'{$hash}',{$id},'{$user_ip}'");
    }
  }
  // The user name last used from this address.
  function user_ip_remember($id) {
    global $user_ip;
    if (sql_select("IP", "id", "addr='{$user_ip}'")->rowCount() == 0) {
      sql_insert("IP", "id,addr,user_id", "0,'{$user_ip}',{$id}");
    } else {
      sql_update("IP", "user_id={$id}", "addr='{$user_ip}' AND user_id!={$id}");
    }
  }
  function user_name_of($id) {
    $id = intval($id);
    if ($id > 0 && ($data = sql_data(sql_select("Users", "name", "id={$id}")))) {
      return $data['name'];
    }
    return null;
  }

  // The browser token: 64 hex digits in a cookie, issued on the first visit and renewed
  // on every page view (browsers keep cookies for at most about 400 days).
  $user_token = isset($_COOKIE['fu_token']) ? $_COOKIE['fu_token'] : "";
  if (!preg_match('/^[0-9a-f]{64}$/', $user_token)) {
    $user_token = bin2hex(random_bytes(32));
  }
  if (!isset($_GET['ajax']) || !isset($_COOKIE['fu_token'])) {
    setcookie("fu_token", $user_token, array(
      'expires' => time() + 400 * 24 * 3600,
      'path' => '/',
      'secure' => !empty($_SERVER['HTTPS']),
      'httponly' => true,
      'samesite' => 'Lax',
    ));
  }
  $user_token_hash = hash('sha256', $user_token);

  if (($row = user_token_row($user_token_hash)) && ($name = user_name_of($row['user_id'])) !== null) {
    $user_id = intval($row['user_id']);
    $user_name = $name;
    $user_unset = false;
    sql_update("UserTokens", "last_used=NOW(),last_ip='{$user_ip}'", "id={$row['id']}");
    user_ip_remember($user_id);
  } else if (($data = sql_data(sql_select("IP", "user_id", "addr='{$user_ip}'"))) && ($name = user_name_of($data['user_id'])) !== null) {
    $user_id = intval($data['user_id']);
    $user_name = $name;
    $user_unset = false;
    user_token_bind($user_token_hash, $user_id);
  }

  // Set or change the user name of this browser (other browsers keep theirs).
  if (isset($_POST['user-name'])) {
    $new_name = safe_str(trim(unsafe_str($_POST['user-name'])));
    if ($new_name === "" || $new_name == "Unknown") {
      array_push($warn, "Please enter a user name.");
    } else {
      if (sql_select("Users", "id", "name='{$new_name}'")->rowCount() == 0) {
        sql_insert("Users", "id,name", "0,'{$new_name}'");
      } else if ($new_name != $user_name) {
        // Switching to an existing user: their birthday and favorite stay as they are,
        // whatever the form sent along.
        foreach (array('name', 'year', 'month', 'day', 'favorite') as $k) {
          unset($_POST["birthday-{$k}"]);
        }
      }
      if ($data = sql_data(sql_select("Users", "id", "name='{$new_name}'"))) {
        $changed = $new_name != $user_name || $user_unset;
        $user_id = intval($data['id']);
        $user_name = $new_name;
        $user_unset = false;
        user_token_bind($user_token_hash, $user_id);
        user_ip_remember($user_id);
        if ($changed) {
          array_push($msg, "This browser now uses the name {$user_name}.");
        }
      }
    }
  }
  $user_birth_favorite = "";
  if ($user_name == "public") {
    $user_birth_y = 2000;
    $user_birth_m = 1;
    $user_birth_d = 1;
  } else {
    $query = sql_select("Birthday", "*", "user_name='{$user_name}'");
    if ($data = sql_data($query)) {
      $user_birth_y = intval($data['year']);
      $user_birth_m = intval($data['month']);
      $user_birth_d = intval($data['day']);
      $user_birth_favorite = safe_str($data['favorite']);
    } else {
      sql_insert("Birthday", "id,user_name,year,month,day,favorite", "0,'{$user_name}',0,0,0,''");
      $user_birth_y = 0;
      $user_birth_m = 0;
      $user_birth_d = 0;
      $user_birth_favorite = "";
    }
  }
  if (!isset($_GET['ajax']) && !$user_unset) {
    array_unshift($msg, "Welcome {$user_name}");
  }
  $admin = FALSE;
  if (isset($_POST['login'])) {
    if (empty($_SERVER['PHP_AUTH_USER']) || empty($_SERVER['PHP_AUTH_PW'])) {
      basic_auth("No Input");
    }
  }
  if (isset($_POST['logout'])) {
    header("HTTP/1.0 401 Unauthorized");
  } else if (!empty($_SERVER['PHP_AUTH_USER']) && !empty($_SERVER['PHP_AUTH_PW'])){
    $login_hash = md5("{$_SERVER['PHP_AUTH_USER']}{$_SERVER['PHP_AUTH_PW']}");
    if ($login_hash == "cf686a8b44e61858048020784fef8120") {
      $admin = TRUE;
      if (!isset($_GET['ajax'])) {
        $msg[0] .= " [admin]";
      }
    } else {
      basic_auth($login_hash);
    }
  }
?>
