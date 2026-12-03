<?php
  function process_link_add() {
    if(!empty($_POST['link-url']) && !empty($_POST['link-name'])){
      $name = safe_str($_POST['link-name']);
      $link = safe_str($_POST['link-url']);
      sql_insert("Links", "id,name,url", "0,'{$name}','{$link}'");
    }
  }
  function process_link_remove() {
    if(!empty($_POST['dellink-id'])){
      $link = intval($_POST['dellink-id']);
      sql_delete("Links", "id='{$link}'");
    }
  }
  function show_links_list() {
    echo "<h3>Links</h3>";
    echo "<ul>";
    echo "<li class=\"action\"><a onclick=\"add_link()\">+ Add new link</a></li>";
    echo "<li class=\"action\"><a onclick=\"delete_link()\">− Delete link</a></li>";
    $query = sql_select("Links");
    while($data = sql_data($query)){
      echo "<li><a href=\"{$data['url']}\" target=\"_blank\">({$data['id']}){$data['name']}</a></li>";
    }
    echo "</ul>";
  }
  function show_tags_list($file_tag) {
    echo "<h3>Tags</h3>";
    echo "<ul>";
    echo "<li class=\"current\">";
    echo "<img class=\"tag-icon\" src=\"/favicon.ico\" alt=\"\">";
    echo "<a class=\"highlighting\" href=\"/file-uploader/?tag={$file_tag}\">{$file_tag}</a>";
    echo "</li>";
    $query = sql_select("SentFiles", "tag", "tag!='$file_tag'", "tag desc");
    while($data = sql_data($query)){
      // Files can be dragged onto a tag to move them there.
      $removable = is_removable_file($data['tag']) ? "1" : "0";
      echo "<li class=\"drop-tag\" data-drop-tag=\"{$data['tag']}\" data-removable=\"{$removable}\">";
      echo "<img class=\"tag-icon\" src=\"/favicon.ico\" alt=\"\">";
      echo "<a href=\"/file-uploader/?tag={$data['tag']}\">{$data['tag']}</a>";
      echo "</li>";
    }
    echo "<li class=\"action drop-tag\" data-drop-new-tag=\"1\"><a onclick=\"change_tag()\">+ Create a new tag</a></li>";
    echo "<li class=\"hide\"><a onclick=\"change_user_name()\">Change username</a></li>";
    global $admin;
    if ($admin) {
      echo "<li class=\"hide\"><a onclick=\"logout()\">Logout</a></li>";
    } else {
      echo "<li class=\"hide\"><a onclick=\"login()\">Login</a></li>";
    }
    echo "<li class=\"hide\"><a href=\"/phpmyadmin\" target=\"_blank\">phpMyAdmin</a></li>";
    echo "</ul>";
  }
?>
