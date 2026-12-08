# file-uploader

ファイル共有の Web ページ（ファイルアップローダ、LaTeX エディタ、Slack アーカイブ）。
Node.js（Express）+ SQLite で動き、pm2 で常駐させます。

## 必要なもの

- Node.js 18 以上、pm2（`npm install -g pm2`）
- 変換に使うコマンド: ImageMagick（`convert`, `identify`）、Ghostscript（`gs`）、`zip` / `unzip`、
  TeX Live（`platex`, `dvipdfmx` など）、`pdfjam`（PDF の結合）

## セットアップ

```sh
npm install
cp config.example.json config.json   # 必要なら編集（ポート、保存先など）
pm2 start ecosystem.config.js
pm2 save && pm2 startup              # OS 起動時に自動起動
pm2 logs file-uploader               # 初回起動時の管理者パスワードがここに出ます
```

初回起動時、管理者がいなければ `admin` ユーザが作られ、パスワードがログに表示されます。
`/login` でログインし、管理者ページ `/admin/` でパスワードを変更してください。

### config.json

| キー | 既定値 | 内容 |
| --- | --- | --- |
| `host` / `port` | `0.0.0.0` / `3000` | 待ち受けアドレスとポート（環境変数 `HOST` / `PORT` でも指定可） |
| `db_path` | `data/file-uploader.sqlite3` | SQLite データベース |
| `storage_dir` | `file-uploader` | アップロードされたファイルの置き場（この下の `files/<タグ>/<コード>/`） |
| `slack_dir` | `slack-archiver` | Slack アーカイブの添付ファイル（この下の `files/`） |
| `trust_proxy` | `false` | nginx などのリバースプロキシの後ろに置くとき `true`（`X-Forwarded-*` / `X-Real-IP` を信用） |
| `tls` | `null` | Node で直接 HTTPS にする場合 `{"cert": "fullchain.pem", "key": "privkey.pem"}` |
| `http_redirect_port` | `null` | `tls` 使用時、このポートの HTTP を HTTPS にリダイレクト（例: 80） |
| `max_upload_files` / `max_upload_bytes` | `100` / 1 GiB | 1 リクエストあたりの上限（ブラウザが大きなアップロードを分割します） |

## ログイン方式

管理者ページの **Server settings → `auth_mode`** で切り替えます（即時反映）。

- `ip`（既定・従来どおり）: IP アドレス＋ブラウザ識別子（Cookie）でユーザを判別します。
  名前を入力するだけで使え、ログインは管理者権限を得るときだけ必要です。
  パスワードを設定したユーザには、ログインしない限り切り替えられません。
- `password`: ユーザ名とパスワードでのログインが必須になります（アップロードされたファイルの取得も含む）。
  ユーザは管理者ページで作成します。`allow_signup` をオンにするとログイン画面から誰でも登録できます。
  切り替える前に、ログインが必要なユーザにパスワードを設定してください。

## 管理者ページ（`/admin/`）

phpMyAdmin の代わりです。

- **Server settings**: ログイン方式、メンテナンスモード（`debug`）、HTTPS / ドメインへのリダイレクト、
  1 ページのファイル数、自動更新間隔、ゴミ箱の保存日数など（旧 `ServerConfig` テーブル）
- **Users**: ユーザの追加、パスワードの設定・削除、名前の変更（タグ・ファイル・誕生日も移動）、
  管理者権限の付与、全ブラウザのログアウト、削除
- **Browsers**: ブラウザ（Cookie）と IP アドレスの対応の確認・削除
- **System**: データベースのバックアップのダウンロード

管理者ページに入れなくなったときはコマンドラインで操作できます。

```sh
npm run admin -- list-users
npm run admin -- set-password admin            # パスワードを再発行
npm run admin -- make-admin <name>
npm run admin -- set auth_mode ip              # ログイン方式を戻す
npm run admin -- get                           # 設定の一覧
```

## PHP / MySQL 版からの移行

1. PHP 版を止め、このリポジトリを更新して `npm install` します。
2. MySQL のデータを SQLite にコピーします（ID はそのまま。サーバは止めた状態で）。

   ```sh
   npm run import-mysql -- --host localhost --user webserver --password '...' --database FileUploader
   ```

3. `config.json` の `storage_dir` を、PHP 版の `files/` があるフォルダ（PHP 版の `file-uploader/`）にします。
   Slack の添付ファイルも同様に `slack_dir` を合わせます。
4. 引き継いだ設定（`https_only`, `domain_only`, `domain_name`, `ip_only`）を確認します。
   Node を HTTP で直接公開する場合は `https_only` を 0 にしないとリダイレクトがループします。
5. 旧版の管理者は Basic 認証でした。初回起動で作られる `admin` でログインし、
   必要なユーザに管理者権限とパスワードを付けてください。

Slack アーカイブのデータ（`SlackArchivedData`, `SlackUsers`）を書き込む外部ツールは MySQL に書いているので、
SQLite に書くよう変更するか、`import-mysql` を定期的に実行してください。

## 外部公開

nginx を前に置く例（`config.json` で `"trust_proxy": true`, `"host": "127.0.0.1"`）:

```nginx
server {
    listen 443 ssl http2;
    server_name example.com;
    # ssl_certificate ...; ssl_certificate_key ...;
    client_max_body_size 1100m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout 900s;
    }
}
```

公開時の注意:

- 不特定多数に公開するなら `auth_mode` は `password` にしてください（`ip` モードでは誰でも名前を選べます）。
- 他サイトからの POST は拒否し、Cookie は `SameSite=Lax` / `HttpOnly` です。
- アップロードされた HTML / SVG はスクリプトが動かないよう `Content-Security-Policy: sandbox` 付きで返します。
- データベースは `db_path` の 1 ファイル（と `-wal` / `-shm`）です。管理者ページからバックアップを取れます。

## 構成

```
server/app.js          Express の設定とルーティング
server/uploader.js     ファイルアップローダ（/file-uploader/）
server/conversions.js  ファイル変換と TeX のコンパイル（tex2pdf.sh）
server/editor.js       LaTeX エディタ（/latex-editor/）
server/slack.js        Slack アーカイブ（/slack-archiver/）
server/auth.js         ユーザの判別（IP＋ブラウザ / パスワード）
server/pages.js        ログイン画面と管理者ページ（/login, /admin/）
server/db.js           SQLite のテーブルと設定
server/cli.js          コマンドラインの管理ツール
scripts/import-mysql.js  MySQL（PHP 版）からの移行
file-uploader/, latex-editor/, slack-archiver/, admin/   ブラウザ側の JS / CSS / 画像
```
