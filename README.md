# index01

Pebble Index01 (ウェアラブルレコーダー) の Webhook を受け取り、音声・文字起こしを保存して Slack に通知し、Web UI で閲覧できるようにする Cloudflare Workers アプリ。Hono を使った thin worker で、ストレージに D1 (メタデータ) と R2 (音声ファイル) を使う。

## できること

- `POST /webhook` で Index01 からの `multipart/form-data` を受け取り、Bearer トークンで認証する
- 音声 (`audio` フィールド) があれば R2 に `audio/<id>.m4a` として保存する
- メタデータと文字起こしを D1 に保存する
- multipart としてパースできないボディが来た場合も、生のバイト列を R2 に `raw/<id>.bin` として保存し、`status='unparsed'` で記録した上で 200 を返す (デバイスのリトライ挙動が不明なため、失敗させて録音を失うことを避ける)
- 保存後、Slack Incoming Webhook に通知する (`ctx.waitUntil` で実行するためリクエストの応答を遅らせない)。Slack への通知が失敗してもリクエスト自体は失敗させず、失敗内容は該当レコードの `notify_error` に記録する
- `GET /` (一覧) と `GET /r/:id` (詳細) で Basic 認証の閲覧 UI を提供する (Hono の JSX でサーバーサイドレンダリング)
- `GET /r/:id/audio` は HTTP Range に対応した音声ストリーミングを提供し、ブラウザの `<audio>` 要素でシークできる
- `GET /health` は認証不要のヘルスチェック (`{"ok":true}`)

## Webhook 仕様の出典

Index01 の Webhook 送信仕様は、ベンダーのドキュメントに従う。

<https://help.repebble.com/en/articles/15724406-index-advanced-features-mcp-webhook>

- `HTTPS POST`、`Content-Type: multipart/form-data; boundary=<uuid>`
- 音声を含む場合、`X-Audio-Size` ヘッダに M4A のバイト数が入る
- ユーザー定義のヘッダは常に送信される (このアプリではここに Bearer トークンを載せる)
- ベンダー側のドキュメントには、リトライ挙動・タイムアウト・期待するレスポンスについての記載がない

### Webhook のフィールド

| フィールド | 種類 | 内容 |
| --- | --- | --- |
| `recordedAt` | multipart フィールド (text) | 録音日時 (Unix epoch ミリ秒) |
| `client` | multipart フィールド (text) | 送信元クライアント (例: `ring`) |
| `transcription` | multipart フィールド (text) | 文字起こし結果。文字起こしが成功し、かつ含める設定の場合のみ |
| `audio` | multipart フィールド (`audio/mp4`) | 音声本体。含める設定の場合のみ |
| `X-Audio-Size` | HTTP ヘッダ | 音声を含む場合の M4A バイト数 |
| `Authorization` | HTTP ヘッダ (ユーザー定義) | このアプリが要求する Bearer トークン |

## ローカル開発

```bash
npm ci
cp .dev.vars.example .dev.vars
npm run migrate:local
npm run dev
```

`.dev.vars` はローカル専用の環境変数ファイルで、`.gitignore` に含まれておりコミットされない。値の形は `.dev.vars.example` を参照する。

## テスト

```bash
npm test        # vitest run (@cloudflare/vitest-pool-workers 上で実行)
npm run typecheck  # tsc --noEmit
```

## デプロイ

### 1. D1 と R2 のリソースを作る

```bash
npx wrangler d1 create index01
npx wrangler r2 bucket create index01
```

`wrangler d1 create` の出力に含まれる `database_id` を、`wrangler.jsonc` の `d1_databases[0].database_id` (プレースホルダー `00000000-0000-0000-0000-000000000000` になっている箇所) に貼り付ける。

### 2. マイグレーションを本番 D1 に適用する

```bash
npm run migrate:remote
```

### 3. シークレットを登録する

`WEBHOOK_TOKEN` は推測されない値にする。例えば以下で生成できる。

```bash
openssl rand -hex 32
```

その値を含め、以下のシークレットを登録する。

```bash
npx wrangler secret put WEBHOOK_TOKEN
npx wrangler secret put DASHBOARD_USER
npx wrangler secret put DASHBOARD_PASSWORD
npx wrangler secret put SLACK_WEBHOOK_URL
```

`SLACK_WEBHOOK_URL` が未設定の場合、Slack への通知は静かにスキップされる。

### 4. デプロイして URL を確認する

```bash
npm run deploy
```

出力される `https://<worker名>.<account>.workers.dev` (例: `https://index01.example.workers.dev`。`<worker名>` と `<account>` は実際のデプロイ結果に置き換える) を控える。

### 5. `PUBLIC_BASE_URL` を実 URL に直して再デプロイする

`wrangler.jsonc` の `vars.PUBLIC_BASE_URL` (デフォルトは `http://localhost:8787`) を Step 4 で確認した実際の URL に書き換えてから、もう一度デプロイする。

```bash
npm run deploy
```

`PUBLIC_BASE_URL` は Slack 通知メッセージ内のリンク生成に使われる var (secret ではない) で、`wrangler.jsonc` にそのまま書く。

## Index01 アプリ側の設定

Index01 の設定画面 (MCP Webhook) に以下を入力する。

| 項目 | 値 |
| --- | --- |
| Webhook URL | `https://<worker名>.<account>.workers.dev/webhook` |
| Header 名 | `Authorization` |
| Header 値 | `Bearer <WEBHOOK_TOKEN>` (Step 3 で登録した値) |
| Send | 音声・文字起こしのどちらを送るかを選ぶ設定。両方送ると音声も文字起こしも残る |

## エンドポイント一覧

| メソッド・パス | 認証 | 内容 |
| --- | --- | --- |
| `GET /health` | 不要 | ヘルスチェック。`{"ok":true}` を返す |
| `POST /webhook` | Bearer トークン (`Authorization: Bearer <WEBHOOK_TOKEN>`) | Index01 からの Webhook を受け取る |
| `GET /` | Basic 認証 (`DASHBOARD_USER` / `DASHBOARD_PASSWORD`) | 録音一覧 UI |
| `GET /r/:id` | Basic 認証 | 録音詳細 UI |
| `GET /r/:id/audio` | Basic 認証 | 音声のストリーミング配信 (Range 対応) |
