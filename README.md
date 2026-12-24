# file-uploader

ファイル共有の Web ページ（ファイルアップローダ、LaTeX エディタ、Slack アーカイブ）。
Node.js（Express）+ SQLite で動き、pm2 で常駐させます。

## 必要なもの

- Node.js 22.13 以上（標準の SQLite `node:sqlite` を使うので、ネイティブモジュールのビルドは不要）、pm2（`npm install -g pm2`）
- 変換に使うコマンド: ImageMagick（`convert`, `identify`）、Ghostscript（`gs`）、`zip` / `unzip`、
  TeX Live（`platex`, `dvipdfmx` など）、`pdfjam`（PDF の結合）
- 動画・URL からの保存（任意。無ければそのメニューが使えないだけ）: `ffmpeg` / `ffprobe`、`bwrap`（bubblewrap。
  ffmpeg と yt-dlp をサンドボックスで動かす）、`python3`、`yt-dlp`。YouTube の保存には yt-dlp が JavaScript の実行に
  使う `node`（`/usr/bin/node` など PATH 上のもの）も必要です。状態は管理者ページの **System → Job tools** で確認できます。
- PDF の文字認識（任意）: `pdftoppm` / `pdfinfo`（poppler-utils）、`tesseract`（`sudo apt install tesseract-ocr tesseract-ocr-jpn`）

## セットアップ

```sh
npm install
cp config.example.json config.json   # 必要なら編集（ポート、保存先など）
cp .env.example .env                 # メール（Resend）とサイトの URL
pm2 start ecosystem.config.js
pm2 save && pm2 startup              # OS 起動時に自動起動
pm2 logs file-uploader               # 起動時の管理者のユーザ名とパスワードがここに出ます
```

### 起動時の管理者

サーバは起動するたびに、ランダムなユーザ名とパスワードの管理者アカウントを作り、ログ（`pm2 logs file-uploader`）にだけ表示します。

```
 Administrator for this run of the server (replaced at the next start):
   user name: k7mqx2hfa9tp
   password:  ...
```

- ユーザ名は既存のユーザ・申請中の名前・タグ・誕生日・`files/` のフォルダのどれとも重ならないものが選ばれます。
- 次に起動すると、前回の起動時の管理者（とそのブラウザのログイン）は削除され、新しいものに置き換わります。
- このアカウントは管理者ページ（`/admin/`）専用です（ファイルのアップロードなどはできず、メールアドレス・パスワード・名前も変更できません）。
- 管理者ページに入れなくなったら、`pm2 restart file-uploader` してログを見れば入れます。

初回はこのアカウントで `/login` からログインし、管理者ページの **Users** で自分のアカウント（メールアドレス必須）を作って
**Make admin** で管理者にしてください。メールアドレスはアカウント申請の通知とパスワードの再設定に使います。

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
| `yt_dlp_dir` | `""` | `yt-dlp` が PATH に無いときに置いてあるディレクトリ（環境変数 `YT_DLP_DIR` でも指定可） |
| `max_jobs` / `max_jobs_per_user` | `1` / `5` | 同時に動かす動画ジョブの数（残りは順番待ち）と、1 ユーザが積める数 |

## サーバメッセージ

管理者は、ツールバーの **Messages** から全員に見せるメッセージ（お知らせ / 警告）を追加・削除できます（簡易認証のときは誰でも）。
右下の「Welcome …」のすぐ下のトーストに、近づいている誕生日のお知らせと一緒に 10 秒ごとに切り替えて表示され、
切り替わるたびにスライドして色付きの枠が光ります。削除するまで出続け、ほかの人の画面にも一覧の再読み込みで反映されます。

- URL（`http://` / `https://`）は 1 つのメッセージに 1 つまで。2 つ以上書くと入力中に警告が出て、サーバも保存しません
- URL のあるメッセージが出ている間は、メッセージ欄のどこ（「Welcome …」やメッセージの間も）をクリック（タップ）しても
  リンク先を新しいタブで開きます。そうでないときは、クリックしたメッセージがそのタブでは隠れます
  （サーバメッセージは新しいものが追加されるとまた出ます）
- メッセージはマウスが近づくと画面の四隅へ逃げます。横から近づくと上下へ、上下から近づくと左右へ（そこにもマウスがあれば対角へ）。
  マウスが離れて 2 秒で右下に戻ります。Shift を押している間は止まるので、クリックできます
- スマホなどのタッチ画面では逃げません。スワイプで好きな位置へ動かせて、タップで URL を開きます

## ファイル名の変更

ファイル一覧の鉛筆ボタンで、自分のタグ（と public、管理者はすべて）のファイルの名前を変えられます（フォルダはそのまま）。
同じアップロードに同じ名前のファイル（ゴミ箱の中のものも）があるときは警告を出し、「上書きする」を選ぶと
そのファイルのレコードとファイルを削除してから名前を変えます。

## 変換と動画のジョブ

ファイル一覧の変換メニュー（右クリック / 選択して Convert）:

- 画像: PDF にまとめる、GIF アニメ / MP4 動画にする（選んだ順に 1 枚ずつ）、メタデータ（EXIF・GPS）の削除
- 画像: スライドショー（ジョブ）— アップロード順に 1 枚 2〜10 秒、切り替え効果（ランダム / フェード / なし）付きの `slideshow.mp4`。
  同じアップロードに音声ファイル（mp3 など）があれば BGM にして、動画の長さで切ってフェードアウトします（200 枚まで）
- PDF: 各ページを JPG に（300 dpi）、結合
- PDF: 文字認識（ジョブ）— 各ページを JPG（300 dpi）にし、その画像から Tesseract で文字を読み取って、
  ページ画像 `<名前>-001.jpg`… と全ページのテキスト `<名前>.ocr.txt`（ページごとに `===== Page N / 全体 =====` の見出し）を
  PDF と同じフォルダに作ります。言語は日本語（+英語）か英語のみ。500 ページまで（`tools/pdf-ocr`）
- ZIP: 展開（`<名前>/` の下へ。5000 ファイル / 4 GiB まで、パスのはみ出し・シンボリックリンクは無視）
- 動画: MP4（H.265）への変換 — 時間がかかるのでジョブとして裏で動きます

ツールバーの **Save from URL** で、YouTube などの URL から動画（または画像）を保存できます。開始・終了時刻で切り出し、
画質（高画質 / 標準 / 速さ優先 = x265 の preset slow / medium / veryfast）を選べます。

ジョブは右下のパネルに進捗が出ます。情報を取得 → ダウンロード → 変換 → 保存 の段階ごとに区切ったバーで、
ダウンロードは映像・音声それぞれのバイト数、変換は ffmpeg の再生位置から、速度（倍速）と残り時間を表示します。
タブのタイトルにも % が出て、終わるとデスクトップ通知します。キャンセルでき、サーバ再起動時に動いていたジョブは失敗扱いになります。
コマンドは `tools/`（favorite-configurations の `ffmpeg-*`。`ffmpeg-video` に進捗用の `--events` と `--preset` を追加、`ffmpeg-slideshow` は作り直し）を
`nice` 付きで実行し、URL はローカルネットワーク宛てを拒否します（`ffmpeg-urlcheck`）。

## メール（Resend）

アカウント申請の通知・承認／却下のお知らせ・パスワード再設定のリンクをメールで送ります。
upcoming-conferences と同じく nodemailer で Resend の SMTP を使います。`.env`（または環境変数）に設定します。

| 変数 | 例 | 内容 |
| --- | --- | --- |
| `APP_BASE_URL` | `https://files.example.com` | メール内のリンクに使うサイトの URL（公開時は必ず設定） |
| `SMTP_HOST` | `smtp.resend.com` | 空ならメール機能は無効で、簡易認証になります（下の「ログイン方式」） |
| `SMTP_PORT` / `SMTP_SECURE` | `587` / `false` | |
| `SMTP_USER` / `SMTP_PASS` | `resend` / Resend の API キー | |
| `MAIL_FROM` | `no-reply@example.com` | Resend で認証したドメインのアドレス |

設定後、管理者ページの **System → Send test mail** で送信を確認できます。

## アカウント

（メールを設定した場合。`SMTP_HOST` が空の簡易認証では、名前を入力するだけでユーザが作られます。）

アカウントを作れるのは次の 2 通りだけです。どちらもメールアドレスが必須です。

- **申請と承認**: `/signup` でユーザ名・メールアドレス・パスワードを入力して申請 →
  メールアドレスのある管理者に通知 → 管理者ページの **Account applications** で承認（アカウント作成・本人に通知）か却下。
  申請の受付は設定 `allow_applications` でオフにできます。
- **管理者が作成**: 管理者ページの **Users** で名前とメールアドレスを入力。パスワードを空にすると、
  本人にパスワード設定用のリンク（72 時間有効）がメールで届きます。

パスワードを忘れたときは、ログイン画面の「パスワードを忘れた場合」（`/forgot`）からメールアドレスかユーザ名を入力すると、
登録メールアドレスに再設定用のリンク（1 時間有効・1 回限り）が届きます。パスワードを変えると、ほかのブラウザのログインは解除されます。
管理者は Users の **Reset mail** で再設定メールを送ることもできます。

PHP 版から引き継いだユーザにはメールアドレスがありません。管理者が Users の **Email** で登録するか、
本人がパスワードでログインするとプロフィール画面で登録を求められます。

## ログイン方式

### 簡易認証（`SMTP_HOST` が空のとき）

メールを設定していないときは、設定 `auth_mode` に関係なくこの方式になります。

- ブラウザごとのトークン（Cookie）だけでユーザを判別します。IP アドレスは使いません。
- トークンにユーザが結び付いていないブラウザは `public` として扱われ、名前の入力を求められます。
- プロフィール画面で名前を入力すると、そのブラウザがそのユーザになります。新しい名前ならユーザが作られ、
  既存の名前ならパスワードなしで切り替わります（PHP 版と同じです）。
- ユーザ名とパスワードによるログイン、アカウント申請、パスワード再設定、メールは使いません
  （`/signup`, `/forgot`, `/reset` はファイルアップローダに移ります）。
- `/login` は管理者ページ専用で、サーバ起動時にログに出る管理者だけがログインできます。

### メールを設定したとき

管理者ページの **Server settings → `auth_mode`** で切り替えます（即時反映）。

- `ip`（既定・従来どおり）: IP アドレス＋ブラウザ識別子（Cookie）でユーザを判別します。
  パスワードのあるユーザは、ブラウザごとに一度ログインが必要です（その後は Cookie で覚えます）。
  PHP 版から引き継いだパスワードのないユーザは、すでにその名前で使っていたブラウザ（Cookie または IP アドレス）からだけ使えます。
  プロフィール画面で既存の別ユーザの名前に変える（マージする）ときは、そのユーザのパスワードが必要です。
  パスワードのないユーザには切り替えられないので、管理者がパスワードを設定するか Reset mail を送ってください。
  新しい名前を入力してユーザを作ることはできません（申請か管理者の作成のみ）。
- `password`: ユーザ名とパスワードでのログインが必須になります（アップロードされたファイルの取得も含む）。
  ユーザ名の代わりにメールアドレスでもログインできます。
  切り替える前に、ログインが必要なユーザにパスワードを設定するか、Reset mail で設定してもらってください。

メールを設定したどちらの方式でも、ユーザが判別できない（ログインしていない）ブラウザには、ファイル一覧・ファイル・タグ・誕生日・
LaTeX エディタ・Slack アーカイブのどれも表示せず、ログイン画面（`/login`）に移ります。

## 管理者ページ（`/admin/`）

phpMyAdmin の代わりです。

- **Server settings**: ログイン方式、メンテナンスモード（`debug`）、HTTPS / ドメインへのリダイレクト、
  1 ページのファイル数、自動更新間隔、ゴミ箱の保存日数など（旧 `ServerConfig` テーブル）
- **Account applications**: アカウント申請の承認・却下（本人にメールで通知）
- **Users**: ユーザの追加（メール必須、パスワード未設定なら設定リンクをメール）、メールアドレスの変更、
  パスワード再設定メールの送信、パスワードの設定・削除、名前の変更（タグ・ファイル・誕生日も移動）、
  管理者権限の付与、全ブラウザのログアウト、削除
- **Browsers**: ブラウザ（Cookie）と IP アドレスの対応の確認・削除
- **System**: メール設定の確認とテスト送信、データベースのバックアップのダウンロード、動画用コマンドの有無と最近のジョブ

管理者ページには、サーバを再起動してログに出る起動時の管理者でいつでも入れます。コマンドラインでも操作できます。

```sh
npm run admin -- list-users
npm run admin -- set-password <name>           # パスワードを再発行
npm run admin -- make-admin <name>
npm run admin -- set-email <name> <email>
npm run admin -- create-user <name> <email> [password] [--admin]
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
5. 旧版の管理者は Basic 認証（ユーザ名とパスワードの MD5 の照合）でしたが、廃止しました。
   ログに出る起動時の管理者でログインし、必要なユーザにパスワードと管理者権限を付けてください。

cron で動かしている Slack 連携のスクリプト（favorite-configurations の `scripts/slack-api-archiver` と
`scripts/slack-api-birthday`）は SQLite を読み書きするよう変更済みです。`slack_api_secret.py` に
データベースの場所を追加してください（cron を実行するユーザがそのファイルとフォルダに書き込める必要があります）。

```python
FILE_UPLOADER_DB = "/path/to/file-uploader/data/file-uploader.sqlite3"   # config.json の db_path
SLACK_FILES_DIR = "/path/to/slack-archiver/files"                          # 省略時は従来のパス（slack_dir + /files）
```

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

- 不特定多数に公開するなら `auth_mode` は `password` にしてください
  （`ip` モードでは、パスワードのないユーザが以前使っていた IP アドレスからのアクセスがそのユーザとして扱われます）。
- 他サイトからの POST は拒否し、Cookie は `SameSite=Lax` / `HttpOnly` です。
- アップロードされた HTML / SVG は `Content-Security-Policy: sandbox allow-scripts …`（`allow-same-origin` なし）付きで返します。
  JavaScript・フォーム・ポップアップ・alert は動きますが、ページはこのサイトとは別の origin として扱われるので、
  開いた人の権限でこのサイトを操作することはできません（その代わり、ページ内で localStorage や cookie は使えません）。
- データベースは `db_path` の 1 ファイル（と `-wal` / `-shm`）です。管理者ページからバックアップを取れます。

## 構成

```
server/app.js          Express の設定とルーティング
server/uploader.js     ファイルアップローダ（/file-uploader/）
server/conversions.js  ファイル変換と TeX のコンパイル（tex2pdf.sh）
server/jobs.js         時間のかかる変換（URL からの保存、動画の変換）のジョブと進捗
server/editor.js       LaTeX エディタ（/latex-editor/）
server/slack.js        Slack アーカイブ（/slack-archiver/）
server/auth.js         ユーザの判別（IP＋ブラウザ / パスワード）
server/pages.js        ログイン・申請・パスワード再設定の画面と管理者ページ（/login, /signup, /forgot, /reset, /admin/）
server/accounts.js     アカウント申請、管理者による作成、メールアドレス、再設定リンク
server/mail.js         メール送信（nodemailer + Resend の SMTP）
server/db.js           SQLite のテーブルと設定
server/cli.js          コマンドラインの管理ツール
scripts/import-mysql.js  MySQL（PHP 版）からの移行
tools/                 ffmpeg / yt-dlp をサンドボックスで動かすスクリプト
file-uploader/, latex-editor/, slack-archiver/, admin/   ブラウザ側の JS / CSS / 画像
```
