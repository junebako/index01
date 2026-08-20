# Index01 Webhook Receiver 設計

作成日: 2026-08-20

## 目的

Pebble Index01 が録音のたびに送ってくる Webhook を受け取り、内容を保存し、
Slack に通知し、あとから Web UI で見返せるようにする。

「デバイスが実際に何を送ってくるか」がまだ手元で確認できていないため、
仕様どおりのフィールドを構造化して保存しつつ、**仕様外のヘッダ・フィールドも
そのまま残す**ことを設計の前提に置く。

## Webhook の送信仕様 (公式ドキュメント)

出典: https://help.repebble.com/en/articles/15724406-index-advanced-features-mcp-webhook

- HTTPS `POST`
- `Content-Type: multipart/form-data; boundary=<uuid>`
- ヘッダ
  - `X-Audio-Size`: M4A ペイロードのバイト数 (音声を送る場合)
  - ユーザー定義ヘッダ: 常に送信される (例: `Authorization: Bearer 123abc`)
- フィールド

  | フィールド | 送信条件 | 型/値 |
  |---|---|---|
  | `recordedAt` | 常に | unix epoch からのミリ秒 |
  | `client` | 常に | テキスト (例: `ring`) |
  | `transcription` | 文字起こし成功時かつ送信対象のとき | テキスト |
  | `audio` | 送信対象のとき | `audio/mp4` (M4A) |

- 送信対象は端末アプリ側で「録音のみ / 文字起こしのみ / 両方」から選べる
- **リトライ・タイムアウト・期待するレスポンスについての記載はない**

この最後の一点が効いてくる。再送されるか不明なので、受信側は
「保存できた限り 2xx を返し、取りこぼさない」方針を採る。

## 構成

Cloudflare Workers 上の Hono アプリ 1 本。

- **D1**: 録音のメタデータと文字起こしテキスト
- **R2**: 音声ファイル本体、およびパース失敗時の生ボディ
- **UI**: Hono の JSX によるサーバーレンダリング (React / Vite は使わない)
- **公開URL**: `workers.dev` のサブドメインをそのまま Webhook URL に使う

薄さを優先し、ビルドは wrangler だけで完結させる。

## エンドポイント

| メソッド | パス | 認証 | 役割 |
|---|---|---|---|
| POST | `/webhook` | Bearer token | 録音を受信して保存・通知 |
| GET | `/` | Basic | 録音一覧 (新しい順) |
| GET | `/r/:id` | Basic | 詳細 (文字起こし全文・音声再生・生データ) |
| GET | `/r/:id/audio` | Basic | R2 から音声をストリーム (Range 対応) |
| GET | `/health` | なし | 生存確認 |

一覧・詳細は 1 ページ 50 件のシンプルなページネーションとする。

## データモデル

### D1: `recordings`

| カラム | 型 | 内容 |
|---|---|---|
| `id` | TEXT PK | `crypto.randomUUID()` |
| `recorded_at` | INTEGER NULL | `recordedAt` (unix ms)。欠落時は NULL |
| `client` | TEXT NULL | `client` フィールド |
| `transcription` | TEXT NULL | 文字起こし全文 |
| `audio_key` | TEXT NULL | R2 のオブジェクトキー |
| `audio_size` | INTEGER NULL | 音声バイト数 |
| `audio_content_type` | TEXT NULL | 例 `audio/mp4` |
| `status` | TEXT | `ok` / `unparsed` |
| `raw_headers` | TEXT | 受信ヘッダを JSON 化 (`authorization` はマスク) |
| `raw_fields` | TEXT | 受信したフィールド名の一覧と、既知以外のテキスト値を JSON 化 |
| `raw_body_key` | TEXT NULL | パース失敗時に生ボディを保存した R2 キー |
| `notify_error` | TEXT NULL | Slack 通知に失敗したときのエラー内容 |
| `created_at` | INTEGER | 受信時刻 (unix ms) |

インデックス: `created_at DESC`

### R2 のキー設計

- 音声: `audio/<id>.m4a`
- 生ボディ: `raw/<id>.bin`

## 受信処理の流れ

1. `Authorization: Bearer <token>` を `WEBHOOK_TOKEN` と**定数時間比較**する。
   不一致・欠落なら 401 で終了 (何も保存しない)。
2. `request.formData()` で multipart をパースする。
3. 既知フィールド (`recordedAt` / `client` / `transcription` / `audio`) を取り出す。
   それ以外のテキストフィールドは `raw_fields` にまとめて保存する。
4. `audio` があれば R2 に保存する。
5. D1 に 1 行 INSERT する。
6. `ctx.waitUntil()` で Slack 通知を投げる。
7. `200 {"id": "..."}` を返す。

`recordedAt` が数値としてパースできない場合は NULL のまま保存し、
`raw_fields` に元の文字列を残す。受信そのものは失敗させない。

## エラー方針

| 状況 | 応答 | 挙動 |
|---|---|---|
| トークン不正 | 401 | 保存しない |
| multipart のパース失敗 | 200 | 生ボディを R2 に保存し `status='unparsed'` で記録 |
| D1 / R2 への保存が失敗 | 500 | 異常を正しく伝える |
| Slack 通知が失敗 | 200 | `notify_error` に記録。受信自体は成功扱い |

パース失敗を 200 で受けるのは、再送仕様が不明な以上、
生データを確保することが最優先だから。詳細ページで生ボディを
ダウンロードして中身を確かめられるようにする。

## 認証とシークレット

| 名前 | 用途 |
|---|---|
| `WEBHOOK_TOKEN` | `/webhook` の Bearer token |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | 閲覧 UI の Basic 認証 |
| `SLACK_WEBHOOK_URL` | Slack Incoming Webhook |

すべて `wrangler secret put` で設定し、リポジトリには置かない。
`SLACK_WEBHOOK_URL` が未設定なら通知処理をスキップする (ローカル開発用)。

## Slack 通知

Incoming Webhook に JSON を POST する。

- 文字起こしがある場合: 冒頭 300 文字
- 音声のみの場合: `音声のみ (NN KB)`
- `status='unparsed'` の場合: パースできなかった旨

通知には詳細ページへのリンクを含めない (2026-08-20 改訂)。当初は各メッセージの
末尾にリンクを付ける設計だったが、Slack に URL を流したくないという判断で外した。
リンク生成のためだけに置いていた `PUBLIC_BASE_URL` も削除した。

この結果、通知から該当レコードに直接辿り着く手段はない。文字起こしのない通知
(音声のみ・パース失敗) を受け取ったときは、閲覧 UI の一覧から時刻で探すことになる。

## 表示

- 時刻は JST で表示する
- 一覧は「録音日時 / client / 文字起こしの冒頭 / 音声の有無」
- 詳細は文字起こし全文、`<audio>` による再生、`raw_headers` と `raw_fields` の生表示

## テスト

Vitest + `@cloudflare/vitest-pool-workers` を使い、実際の `FormData` を
組み立てて Worker に投げる統合テストを中心に据える。TDD で進める。

カバーする最低ライン:

- トークンなし / 不正トークンで 401、正しいトークンで 200
- 文字起こしのみ、音声のみ、両方、の 3 パターンで正しく保存される
- `recordedAt` が不正な値でも 200 で保存される
- multipart でないボディを送ると `unparsed` として保存され 200 が返る
- 未知フィールドが `raw_fields` に残る
- Slack 通知が失敗しても 200 が返り `notify_error` が記録される
- 一覧・詳細が Basic 認証なしでは 401

## やらないこと

- 文字起こしの検索・全文検索 (件数が増えてから考える)
- 他システムへの転送 (実データの形を見てから設計する)
- 音声の再エンコードや保持期間の自動削除
- 複数ユーザー対応
