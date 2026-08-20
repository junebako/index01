# Index01 Webhook Receiver Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pebble Index01 が録音のたびに送る Webhook を受け取り、音声と文字起こしを保存し、Slack に通知し、Web UI で見返せる Cloudflare Workers アプリを作る。

**Architecture:** Workers 上の Hono アプリ 1 本。`POST /webhook` で multipart を受け、音声は R2、メタと文字起こしは D1 に入れる。Slack 通知は `ctx.waitUntil()` で後追い。閲覧 UI は Hono の JSX でサーバーレンダリングし、React も Vite も使わない。

**Tech Stack:** Cloudflare Workers / Hono 4 / D1 (素の SQL, ORM なし) / R2 / TypeScript 5.9 / Vitest 4 + `@cloudflare/vitest-pool-workers`

**Spec:** `docs/superpowers/specs/2026-08-20-index01-webhook-design.md`

## Global Constraints

- パッケージは Workers ランタイムで動くものだけ。Node.js 専用 API は使わない (`nodejs_compat` は付けない)
- ORM を入れない。D1 は `env.DB.prepare().bind()` で直接叩く
- React / Vite / バンドラ設定を追加しない。ビルドは wrangler に任せる
- 依存バージョン: `hono@^4.13.3` / `wrangler@^4.124.0` / `vitest@^4.1.0` / `@cloudflare/vitest-pool-workers@^0.22.0` / `typescript@^5.9.3`
  - TypeScript は 5 系に固定する。7 系が出ているが、Workers types と Hono の型が追随しているか未確認なので、確認できるまで上げない
- `compatibility_date` は `2026-08-20`
- シークレットをリポジトリに置かない。`.dev.vars` は `.gitignore` に入れる
- ログにも UI にも `Authorization` ヘッダの値をそのまま出さない。必ずマスクする
- 表示する時刻は JST
- 日本語のドキュメント・コミットメッセージでは半角の括弧・記号を使う

---

## File Structure

| ファイル | 責務 |
|---|---|
| `package.json` | 依存とスクリプト |
| `tsconfig.json` | TS 設定 (`jsxImportSource: hono/jsx`) |
| `wrangler.jsonc` | Workers / D1 / R2 / vars の設定 |
| `vitest.config.ts` | vitest-pool-workers の設定と D1 マイグレーション読み込み |
| `.gitignore` | `node_modules` / `.wrangler` / `.dev.vars` |
| `migrations/0001_create_recordings.sql` | `recordings` テーブル |
| `src/types.ts` | `Env` (バインディングとシークレットの型) と `Recording` 型 |
| `src/db.ts` | D1 アクセス (insert / list / get) |
| `src/auth.ts` | Webhook の Bearer 検証と UI の Basic 認証 |
| `src/webhook.ts` | `POST /webhook` のハンドラ |
| `src/slack.ts` | Slack Incoming Webhook への通知 |
| `src/views.tsx` | 一覧と詳細の JSX |
| `src/index.ts` | ルーティングの組み立て |
| `test/*.test.ts` | 統合テスト |
| `test/setup.ts` | D1 マイグレーション適用 |
| `README.md` | セットアップとデプロイ手順 |

---

### Task 1: プロジェクト初期化とテスト基盤

**Files:**
- Create: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.gitignore`, `.dev.vars.example`, `src/types.ts`, `src/index.ts`, `test/health.test.ts`, `test/env.d.ts`
- Test: `test/health.test.ts`

**Interfaces:**
- Consumes: なし
- Produces:
  - `src/types.ts` が `export type Env = { DB: D1Database; BUCKET: R2Bucket; WEBHOOK_TOKEN: string; DASHBOARD_USER: string; DASHBOARD_PASSWORD: string; SLACK_WEBHOOK_URL?: string; PUBLIC_BASE_URL: string }`
  - `src/index.ts` が `export default app`、`app` は `Hono<{ Bindings: Env }>`

- [ ] **Step 1: 依存をインストールする**

```bash
npm init -y
npm pkg set name=index01 private=true type=module
npm i hono@^4.13.3
npm i -D wrangler@^4.124.0 typescript@^5.9.3 vitest@^4.1.0 @cloudflare/vitest-pool-workers@^0.22.0 @cloudflare/workers-types@latest
npm pkg set scripts.dev="wrangler dev"
npm pkg set scripts.deploy="wrangler deploy"
npm pkg set scripts.test="vitest run"
npm pkg set scripts.typecheck="tsc --noEmit"
npm pkg set scripts.migrate:local="wrangler d1 migrations apply index01 --local"
npm pkg set scripts.migrate:remote="wrangler d1 migrations apply index01 --remote"
```

- [ ] **Step 2: `.gitignore` を書く**

```
node_modules/
.wrangler/
.dev.vars
dist/
```

- [ ] **Step 3: `tsconfig.json` を書く**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "types": ["@cloudflare/workers-types", "@cloudflare/vitest-pool-workers"],
    "jsx": "react-jsx",
    "jsxImportSource": "hono/jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "verbatimModuleSyntax": true
  },
  "include": ["src/**/*.ts", "src/**/*.tsx", "test/**/*.ts", "vitest.config.ts"]
}
```

- [ ] **Step 4: `wrangler.jsonc` を書く**

D1 と R2 の `database_id` / `bucket_name` は Task 9 で実リソースを作ってから埋める。テストは miniflare がローカルに用意するので、この時点ではプレースホルダの id でもテストは通る。

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "index01",
  "main": "src/index.ts",
  "compatibility_date": "2026-08-20",
  "observability": { "enabled": true },
  "vars": {
    "PUBLIC_BASE_URL": "http://localhost:8787"
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "index01",
      "database_id": "00000000-0000-0000-0000-000000000000",
      "migrations_dir": "migrations"
    }
  ],
  "r2_buckets": [
    {
      "binding": "BUCKET",
      "bucket_name": "index01"
    }
  ]
}
```

- [ ] **Step 5: `.dev.vars.example` を書く**

```
WEBHOOK_TOKEN=dev-token
DASHBOARD_USER=admin
DASHBOARD_PASSWORD=dev-password
SLACK_WEBHOOK_URL=
```

そのうえで `cp .dev.vars.example .dev.vars` して手元用の値を入れる。`.dev.vars` はコミットしない。

- [ ] **Step 6: `src/types.ts` を書く**

```ts
export type Env = {
  DB: D1Database
  BUCKET: R2Bucket
  WEBHOOK_TOKEN: string
  DASHBOARD_USER: string
  DASHBOARD_PASSWORD: string
  SLACK_WEBHOOK_URL?: string
  PUBLIC_BASE_URL: string
}

export type RecordingStatus = 'ok' | 'unparsed'

export type Recording = {
  id: string
  recorded_at: number | null
  client: string | null
  transcription: string | null
  audio_key: string | null
  audio_size: number | null
  audio_content_type: string | null
  status: RecordingStatus
  raw_headers: string
  raw_fields: string
  raw_body_key: string | null
  notify_error: string | null
  created_at: number
}
```

- [ ] **Step 7: `vitest.config.ts` を書く**

`readD1Migrations` で `migrations/` を読み、テスト側の `setup.ts` に渡す。`migrations/` はまだ空だが、空配列が返るだけでエラーにはならない。

```ts
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineWorkersConfig, readD1Migrations } from '@cloudflare/vitest-pool-workers/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineWorkersConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, 'migrations'))

  return {
    test: {
      setupFiles: ['./test/setup.ts'],
      poolOptions: {
        workers: {
          singleWorker: true,
          wrangler: { configPath: './wrangler.jsonc' },
          miniflare: {
            bindings: {
              TEST_MIGRATIONS: migrations,
              WEBHOOK_TOKEN: 'test-token',
              DASHBOARD_USER: 'admin',
              DASHBOARD_PASSWORD: 'test-password',
              SLACK_WEBHOOK_URL: 'https://hooks.slack.example/services/test',
              PUBLIC_BASE_URL: 'https://index01.test',
            },
          },
        },
      },
    },
  }
})
```

- [ ] **Step 8: `test/env.d.ts` を書く**

```ts
import type { Env } from '../src/types'

declare module 'cloudflare:test' {
  interface ProvidedEnv extends Env {
    TEST_MIGRATIONS: D1Migration[]
  }
}
```

- [ ] **Step 9: `test/setup.ts` を書く**

```ts
import { applyD1Migrations, env } from 'cloudflare:test'

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
```

- [ ] **Step 10: 失敗するテストを書く**

`test/health.test.ts`:

```ts
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import app from '../src/index'

describe('GET /health', () => {
  it('認証なしで ok を返す', async () => {
    const ctx = createExecutionContext()
    const res = await app.fetch(new Request('https://index01.test/health'), env, ctx)
    await waitOnExecutionContext(ctx)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })
})
```

- [ ] **Step 11: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (`src/index.ts` が存在しない)

- [ ] **Step 12: `src/index.ts` を書く**

```ts
import { Hono } from 'hono'
import type { Env } from './types'

const app = new Hono<{ Bindings: Env }>()

app.get('/health', (c) => c.json({ ok: true }))

export default app
```

- [ ] **Step 13: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS (1 passed)

- [ ] **Step 14: コミットする**

```bash
git add package.json package-lock.json tsconfig.json wrangler.jsonc vitest.config.ts .gitignore .dev.vars.example src/types.ts src/index.ts test/health.test.ts test/env.d.ts test/setup.ts
git commit -m "feat: Workers + Hono のプロジェクト基盤とテスト環境を用意する"
```

---

### Task 2: D1 スキーマと保存・取得処理

**Files:**
- Create: `migrations/0001_create_recordings.sql`, `src/db.ts`, `test/db.test.ts`
- Test: `test/db.test.ts`

**Interfaces:**
- Consumes: `Env`, `Recording`, `RecordingStatus` (`src/types.ts`)
- Produces:
  - `insertRecording(db: D1Database, recording: Recording): Promise<void>`
  - `listRecordings(db: D1Database, limit: number, offset: number): Promise<Recording[]>`
  - `getRecording(db: D1Database, id: string): Promise<Recording | null>`
  - `setNotifyError(db: D1Database, id: string, message: string): Promise<void>`

- [ ] **Step 1: マイグレーションを書く**

`migrations/0001_create_recordings.sql`:

```sql
CREATE TABLE recordings (
  id TEXT PRIMARY KEY,
  recorded_at INTEGER,
  client TEXT,
  transcription TEXT,
  audio_key TEXT,
  audio_size INTEGER,
  audio_content_type TEXT,
  status TEXT NOT NULL,
  raw_headers TEXT NOT NULL,
  raw_fields TEXT NOT NULL,
  raw_body_key TEXT,
  notify_error TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_recordings_created_at ON recordings (created_at DESC);
```

- [ ] **Step 2: 失敗するテストを書く**

`test/db.test.ts`:

```ts
import { env } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import { insertRecording, listRecordings, getRecording, setNotifyError } from '../src/db'
import type { Recording } from '../src/types'

const base: Recording = {
  id: 'test-1',
  recorded_at: 1755000000000,
  client: 'ring',
  transcription: 'こんにちは',
  audio_key: 'audio/test-1.m4a',
  audio_size: 1234,
  audio_content_type: 'audio/mp4',
  status: 'ok',
  raw_headers: '{}',
  raw_fields: '{"fields":["recordedAt","client","transcription","audio"]}',
  raw_body_key: null,
  notify_error: null,
  created_at: 1755000001000,
}

describe('db', () => {
  it('保存した録音を id で取り出せる', async () => {
    await insertRecording(env.DB, { ...base, id: 'get-1' })

    const found = await getRecording(env.DB, 'get-1')
    expect(found?.transcription).toBe('こんにちは')
    expect(found?.audio_size).toBe(1234)
  })

  it('存在しない id では null を返す', async () => {
    expect(await getRecording(env.DB, 'missing')).toBeNull()
  })

  it('一覧は created_at の新しい順に返る', async () => {
    await insertRecording(env.DB, { ...base, id: 'list-old', created_at: 1000 })
    await insertRecording(env.DB, { ...base, id: 'list-new', created_at: 2000 })

    const rows = await listRecordings(env.DB, 50, 0)
    const ids = rows.map((r) => r.id)
    expect(ids.indexOf('list-new')).toBeLessThan(ids.indexOf('list-old'))
  })

  it('notify_error を後から書き込める', async () => {
    await insertRecording(env.DB, { ...base, id: 'notify-1' })
    await setNotifyError(env.DB, 'notify-1', 'slack responded 500')

    const found = await getRecording(env.DB, 'notify-1')
    expect(found?.notify_error).toBe('slack responded 500')
  })
})
```

- [ ] **Step 3: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (`src/db.ts` が存在しない)

- [ ] **Step 4: `src/db.ts` を書く**

```ts
import type { Recording } from './types'

export async function insertRecording(db: D1Database, recording: Recording): Promise<void> {
  await db
    .prepare(
      `INSERT INTO recordings (
        id, recorded_at, client, transcription,
        audio_key, audio_size, audio_content_type,
        status, raw_headers, raw_fields, raw_body_key, notify_error, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      recording.id,
      recording.recorded_at,
      recording.client,
      recording.transcription,
      recording.audio_key,
      recording.audio_size,
      recording.audio_content_type,
      recording.status,
      recording.raw_headers,
      recording.raw_fields,
      recording.raw_body_key,
      recording.notify_error,
      recording.created_at,
    )
    .run()
}

export async function listRecordings(db: D1Database, limit: number, offset: number): Promise<Recording[]> {
  const { results } = await db
    .prepare('SELECT * FROM recordings ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .bind(limit, offset)
    .all<Recording>()

  return results
}

export async function getRecording(db: D1Database, id: string): Promise<Recording | null> {
  return await db.prepare('SELECT * FROM recordings WHERE id = ?').bind(id).first<Recording>()
}

export async function setNotifyError(db: D1Database, id: string, message: string): Promise<void> {
  await db.prepare('UPDATE recordings SET notify_error = ? WHERE id = ?').bind(message, id).run()
}
```

- [ ] **Step 5: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS

- [ ] **Step 6: コミットする**

```bash
git add migrations/0001_create_recordings.sql src/db.ts test/db.test.ts
git commit -m "feat: recordings テーブルと D1 アクセス処理を追加する"
```

---

### Task 3: Webhook の Bearer 検証

**Files:**
- Create: `src/auth.ts`, `test/auth.test.ts`
- Test: `test/auth.test.ts`

**Interfaces:**
- Consumes: なし
- Produces: `verifyBearerToken(authorizationHeader: string | undefined, expected: string): boolean`

長さが違う場合は `crypto.subtle.timingSafeEqual` が例外を投げるので、先に長さを比べて `false` を返す。漏れるのはトークンの長さだけで、これは許容する。

- [ ] **Step 1: 失敗するテストを書く**

`test/auth.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { verifyBearerToken } from '../src/auth'

describe('verifyBearerToken', () => {
  it('一致すれば true', () => {
    expect(verifyBearerToken('Bearer secret', 'secret')).toBe(true)
  })

  it('値が違えば false', () => {
    expect(verifyBearerToken('Bearer wrong!', 'secret')).toBe(false)
  })

  it('長さが違っても例外を投げずに false', () => {
    expect(verifyBearerToken('Bearer s', 'secret')).toBe(false)
  })

  it('ヘッダがなければ false', () => {
    expect(verifyBearerToken(undefined, 'secret')).toBe(false)
  })

  it('Bearer 以外のスキームなら false', () => {
    expect(verifyBearerToken('Basic secret', 'secret')).toBe(false)
  })

  it('期待値が空文字なら常に false', () => {
    expect(verifyBearerToken('Bearer ', '')).toBe(false)
  })
})
```

- [ ] **Step 2: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (`src/auth.ts` が存在しない)

- [ ] **Step 3: `src/auth.ts` を書く**

```ts
const encoder = new TextEncoder()

export function verifyBearerToken(authorizationHeader: string | undefined, expected: string): boolean {
  if (!authorizationHeader || !expected) return false

  const match = /^Bearer (.+)$/.exec(authorizationHeader)
  if (!match) return false

  const given = encoder.encode(match[1])
  const want = encoder.encode(expected)
  if (given.byteLength !== want.byteLength) return false

  return crypto.subtle.timingSafeEqual(given, want)
}
```

- [ ] **Step 4: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add src/auth.ts test/auth.test.ts
git commit -m "feat: Webhook の Bearer トークン検証を追加する"
```

---

### Task 4: Webhook 受信 (multipart のパースと保存)

**Files:**
- Create: `src/webhook.ts`, `test/webhook.test.ts`
- Modify: `src/index.ts`
- Test: `test/webhook.test.ts`

**Interfaces:**
- Consumes: `verifyBearerToken` (Task 3), `insertRecording` / `getRecording` (Task 2), `Env` / `Recording`
- Produces: `handleWebhook(c: Context<{ Bindings: Env }>): Promise<Response>` を default export しない名前付き export として提供する。`src/index.ts` が `app.post('/webhook', handleWebhook)` で使う。

Slack 通知はまだ入れない。Task 6 で足す。

- [ ] **Step 1: 失敗するテストを書く**

`test/webhook.test.ts`:

```ts
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import app from '../src/index'
import { getRecording } from '../src/db'

const TOKEN = 'test-token'

function post(body: BodyInit, init: RequestInit = {}) {
  return new Request('https://index01.test/webhook', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) },
    body,
    ...init,
  })
}

async function send(req: Request) {
  const ctx = createExecutionContext()
  const res = await app.fetch(req, env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

describe('POST /webhook', () => {
  it('トークンがなければ 401 で保存もしない', async () => {
    const form = new FormData()
    form.set('recordedAt', '1755000000000')
    form.set('client', 'ring')

    const res = await send(
      new Request('https://index01.test/webhook', { method: 'POST', body: form }),
    )

    expect(res.status).toBe(401)
  })

  it('トークンが違えば 401', async () => {
    const form = new FormData()
    form.set('client', 'ring')

    const res = await send(post(form, { headers: { authorization: 'Bearer wrong-token' } }))

    expect(res.status).toBe(401)
  })

  it('文字起こしのみを保存する', async () => {
    const form = new FormData()
    form.set('recordedAt', '1755000000000')
    form.set('client', 'ring')
    form.set('transcription', '牛乳を買う')

    const res = await send(post(form))
    expect(res.status).toBe(200)

    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)
    expect(saved?.status).toBe('ok')
    expect(saved?.transcription).toBe('牛乳を買う')
    expect(saved?.client).toBe('ring')
    expect(saved?.recorded_at).toBe(1755000000000)
    expect(saved?.audio_key).toBeNull()
  })

  it('音声のみを R2 に保存する', async () => {
    const form = new FormData()
    form.set('recordedAt', '1755000000000')
    form.set('client', 'ring')
    form.set('audio', new File([new Uint8Array([1, 2, 3, 4])], 'rec.m4a', { type: 'audio/mp4' }))

    const res = await send(post(form))
    expect(res.status).toBe(200)

    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)
    expect(saved?.audio_key).toBe(`audio/${id}.m4a`)
    expect(saved?.audio_size).toBe(4)
    expect(saved?.audio_content_type).toBe('audio/mp4')
    expect(saved?.transcription).toBeNull()

    const object = await env.BUCKET.get(`audio/${id}.m4a`)
    expect(object).not.toBeNull()
    expect(await object!.arrayBuffer()).toEqual(new Uint8Array([1, 2, 3, 4]).buffer)
  })

  it('音声と文字起こしの両方を保存する', async () => {
    const form = new FormData()
    form.set('recordedAt', '1755000000000')
    form.set('client', 'ring')
    form.set('transcription', '両方入り')
    form.set('audio', new File([new Uint8Array([9])], 'rec.m4a', { type: 'audio/mp4' }))

    const res = await send(post(form))
    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)

    expect(saved?.transcription).toBe('両方入り')
    expect(saved?.audio_key).toBe(`audio/${id}.m4a`)
  })

  it('recordedAt が数値でなくても 200 で保存し、生の値を残す', async () => {
    const form = new FormData()
    form.set('recordedAt', 'not-a-number')
    form.set('client', 'ring')

    const res = await send(post(form))
    expect(res.status).toBe(200)

    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)
    expect(saved?.recorded_at).toBeNull()
    expect(JSON.parse(saved!.raw_fields).values.recordedAt).toBe('not-a-number')
  })

  it('未知のフィールドを raw_fields に残す', async () => {
    const form = new FormData()
    form.set('client', 'ring')
    form.set('mood', 'happy')

    const res = await send(post(form))
    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)

    const rawFields = JSON.parse(saved!.raw_fields)
    expect(rawFields.names).toContain('mood')
    expect(rawFields.values.mood).toBe('happy')
  })

  it('Authorization ヘッダの値を raw_headers に残さない', async () => {
    const form = new FormData()
    form.set('client', 'ring')

    const res = await send(post(form))
    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)

    expect(saved!.raw_headers).not.toContain(TOKEN)
    expect(JSON.parse(saved!.raw_headers).authorization).toBe('[masked]')
  })
})
```

- [ ] **Step 2: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (`src/webhook.ts` が存在しない)

- [ ] **Step 3: `src/webhook.ts` を書く**

```ts
import type { Context } from 'hono'
import { verifyBearerToken } from './auth'
import { insertRecording } from './db'
import type { Env, Recording } from './types'

const KNOWN_FIELDS = ['recordedAt', 'client', 'transcription', 'audio']

function maskHeaders(headers: Headers): string {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key] = key.toLowerCase() === 'authorization' ? '[masked]' : value
  })
  return JSON.stringify(out)
}

function parseRecordedAt(value: string | null): number | null {
  if (value === null) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export async function handleWebhook(c: Context<{ Bindings: Env }>): Promise<Response> {
  if (!verifyBearerToken(c.req.header('authorization'), c.env.WEBHOOK_TOKEN)) {
    return c.json({ error: 'unauthorized' }, 401)
  }

  const id = crypto.randomUUID()
  const now = Date.now()
  const rawHeaders = maskHeaders(c.req.raw.headers)

  const form = await c.req.raw.formData()

  const names: string[] = []
  const values: Record<string, string> = {}
  for (const [name, value] of form.entries()) {
    names.push(name)
    if (typeof value === 'string') values[name] = value
  }

  const recordedAtRaw = form.get('recordedAt')
  const client = form.get('client')
  const transcription = form.get('transcription')
  const audio = form.get('audio')

  let audioKey: string | null = null
  let audioSize: number | null = null
  let audioContentType: string | null = null

  if (audio instanceof File) {
    audioKey = `audio/${id}.m4a`
    audioContentType = audio.type || 'audio/mp4'
    const bytes = await audio.arrayBuffer()
    audioSize = bytes.byteLength
    await c.env.BUCKET.put(audioKey, bytes, {
      httpMetadata: { contentType: audioContentType },
    })
  }

  const recording: Recording = {
    id,
    recorded_at: parseRecordedAt(typeof recordedAtRaw === 'string' ? recordedAtRaw : null),
    client: typeof client === 'string' ? client : null,
    transcription: typeof transcription === 'string' ? transcription : null,
    audio_key: audioKey,
    audio_size: audioSize,
    audio_content_type: audioContentType,
    status: 'ok',
    raw_headers: rawHeaders,
    raw_fields: JSON.stringify({ names, values }),
    raw_body_key: null,
    notify_error: null,
    created_at: now,
  }

  await insertRecording(c.env.DB, recording)

  return c.json({ id }, 200)
}

export { KNOWN_FIELDS }
```

`raw_fields.values` には既知フィールドの文字列値も入る。`transcription` が重複して入るが、生データを丸ごと見たいという目的にはそのほうが素直なので、あえて除外しない。

- [ ] **Step 4: `src/index.ts` にルートを足す**

```ts
import { Hono } from 'hono'
import { handleWebhook } from './webhook'
import type { Env } from './types'

const app = new Hono<{ Bindings: Env }>()

app.get('/health', (c) => c.json({ ok: true }))
app.post('/webhook', handleWebhook)

export default app
```

- [ ] **Step 5: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS

- [ ] **Step 6: コミットする**

```bash
git add src/webhook.ts src/index.ts test/webhook.test.ts
git commit -m "feat: Webhook を受け取って音声とメタデータを保存する"
```

---

### Task 5: パースできないボディのフォールバック

**Files:**
- Modify: `src/webhook.ts`
- Test: `test/webhook-unparsed.test.ts`

**Interfaces:**
- Consumes: Task 4 の `handleWebhook`
- Produces: 変更なし (`handleWebhook` の内部挙動の追加)

`formData()` が例外を投げたら、生ボディを `raw/<id>.bin` に保存して `status='unparsed'` で記録し、200 を返す。ボディは一度しか読めないので、`formData()` を試す前に `arrayBuffer()` で読み切ってから、そのバイト列で `Request` を組み直してパースする。

- [ ] **Step 1: 失敗するテストを書く**

`test/webhook-unparsed.test.ts`:

```ts
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import app from '../src/index'
import { getRecording } from '../src/db'

describe('POST /webhook (パース不能)', () => {
  it('multipart でないボディを生のまま保存して 200 を返す', async () => {
    const req = new Request('https://index01.test/webhook', {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token',
        'content-type': 'multipart/form-data; boundary=broken',
      },
      body: 'これは multipart として壊れている',
    })

    const ctx = createExecutionContext()
    const res = await app.fetch(req, env, ctx)
    await waitOnExecutionContext(ctx)

    expect(res.status).toBe(200)

    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)
    expect(saved?.status).toBe('unparsed')
    expect(saved?.raw_body_key).toBe(`raw/${id}.bin`)

    const object = await env.BUCKET.get(`raw/${id}.bin`)
    expect(await object!.text()).toBe('これは multipart として壊れている')
  })
})
```

- [ ] **Step 2: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (現状は `formData()` の例外がそのまま 500 になる)

- [ ] **Step 3: `src/webhook.ts` のボディ読み取りを差し替える**

`const form = await c.req.raw.formData()` の行を、次に置き換える。

```ts
  const bodyBytes = await c.req.raw.arrayBuffer()

  let form: FormData
  try {
    form = await new Request('https://parse.invalid/', {
      method: 'POST',
      headers: { 'content-type': c.req.header('content-type') ?? '' },
      body: bodyBytes,
    }).formData()
  } catch (error) {
    const rawBodyKey = `raw/${id}.bin`
    await c.env.BUCKET.put(rawBodyKey, bodyBytes)

    await insertRecording(c.env.DB, {
      id,
      recorded_at: null,
      client: null,
      transcription: null,
      audio_key: null,
      audio_size: null,
      audio_content_type: null,
      status: 'unparsed',
      raw_headers: rawHeaders,
      raw_fields: JSON.stringify({ names: [], values: {}, parseError: String(error) }),
      raw_body_key: rawBodyKey,
      notify_error: null,
      created_at: now,
    })

    return c.json({ id, status: 'unparsed' }, 200)
  }
```

- [ ] **Step 4: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS (Task 4 のテストも全部通ったままであること)

- [ ] **Step 5: コミットする**

```bash
git add src/webhook.ts test/webhook-unparsed.test.ts
git commit -m "feat: パースできないボディを生のまま保存して取りこぼさない"
```

---

### Task 6: Slack 通知

**Files:**
- Create: `src/slack.ts`, `test/slack.test.ts`
- Modify: `src/webhook.ts`
- Test: `test/slack.test.ts`

**Interfaces:**
- Consumes: `Recording` / `Env`, `setNotifyError` (Task 2)
- Produces:
  - `buildSlackText(recording: Recording, baseUrl: string): string`
  - `notifySlack(env: Env, recording: Recording): Promise<void>` — 内部で失敗を握り、`setNotifyError` に記録する。呼び出し側には投げない

`fetch` のモックは `cloudflare:test` の `fetchMock` を使う。

- [ ] **Step 1: 失敗するテストを書く**

`test/slack.test.ts`:

```ts
import { env, fetchMock } from 'cloudflare:test'
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { buildSlackText, notifySlack } from '../src/slack'
import { insertRecording, getRecording } from '../src/db'
import type { Recording } from '../src/types'

const base: Recording = {
  id: 'slack-1',
  recorded_at: 1755000000000,
  client: 'ring',
  transcription: null,
  audio_key: null,
  audio_size: null,
  audio_content_type: null,
  status: 'ok',
  raw_headers: '{}',
  raw_fields: '{}',
  raw_body_key: null,
  notify_error: null,
  created_at: 1755000001000,
}

beforeAll(() => {
  fetchMock.activate()
  fetchMock.disableNetConnect()
})

afterEach(() => fetchMock.assertNoPendingInterceptors())

describe('buildSlackText', () => {
  it('文字起こしがあれば本文に含める', () => {
    const text = buildSlackText({ ...base, transcription: '牛乳を買う' }, 'https://index01.test')
    expect(text).toContain('牛乳を買う')
    expect(text).toContain('https://index01.test/r/slack-1')
  })

  it('300 文字を超える文字起こしは切り詰める', () => {
    const text = buildSlackText({ ...base, transcription: 'あ'.repeat(400) }, 'https://index01.test')
    expect(text).toContain('あ'.repeat(300))
    expect(text).not.toContain('あ'.repeat(301))
    expect(text).toContain('...')
  })

  it('音声のみなら容量を出す', () => {
    const text = buildSlackText(
      { ...base, audio_key: 'audio/slack-1.m4a', audio_size: 2048 },
      'https://index01.test',
    )
    expect(text).toContain('音声のみ')
    expect(text).toContain('2 KB')
  })

  it('unparsed ならその旨を出す', () => {
    const text = buildSlackText({ ...base, status: 'unparsed' }, 'https://index01.test')
    expect(text).toContain('パースできませんでした')
  })
})

describe('notifySlack', () => {
  it('Slack が失敗したら notify_error に記録する', async () => {
    await insertRecording(env.DB, { ...base, id: 'slack-fail' })

    fetchMock
      .get('https://hooks.slack.example')
      .intercept({ path: '/services/test', method: 'POST' })
      .reply(500, 'server error')

    await notifySlack(env, { ...base, id: 'slack-fail' })

    const saved = await getRecording(env.DB, 'slack-fail')
    expect(saved?.notify_error).toContain('500')
  })

  it('SLACK_WEBHOOK_URL が未設定なら何もしない', async () => {
    await insertRecording(env.DB, { ...base, id: 'slack-skip' })

    await notifySlack({ ...env, SLACK_WEBHOOK_URL: undefined }, { ...base, id: 'slack-skip' })

    const saved = await getRecording(env.DB, 'slack-skip')
    expect(saved?.notify_error).toBeNull()
  })
})
```

- [ ] **Step 2: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (`src/slack.ts` が存在しない)

- [ ] **Step 3: `src/slack.ts` を書く**

```ts
import { setNotifyError } from './db'
import type { Env, Recording } from './types'

const MAX_TRANSCRIPTION = 300

function formatSize(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`
}

export function buildSlackText(recording: Recording, baseUrl: string): string {
  const link = `${baseUrl}/r/${recording.id}`

  if (recording.status === 'unparsed') {
    return `Index01 から届いたデータをパースできませんでした\n${link}`
  }

  if (recording.transcription) {
    const body =
      recording.transcription.length > MAX_TRANSCRIPTION
        ? `${recording.transcription.slice(0, MAX_TRANSCRIPTION)}...`
        : recording.transcription
    return `${body}\n${link}`
  }

  const size = recording.audio_size === null ? '' : ` (${formatSize(recording.audio_size)})`
  return `音声のみ${size}\n${link}`
}

export async function notifySlack(env: Env, recording: Recording): Promise<void> {
  if (!env.SLACK_WEBHOOK_URL) return

  try {
    const res = await fetch(env.SLACK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: buildSlackText(recording, env.PUBLIC_BASE_URL) }),
    })

    if (!res.ok) {
      await setNotifyError(env.DB, recording.id, `slack responded ${res.status}`)
    }
  } catch (error) {
    await setNotifyError(env.DB, recording.id, String(error))
  }
}
```

- [ ] **Step 4: `src/webhook.ts` から通知を呼ぶ**

`import { notifySlack } from './slack'` を足したうえで、`return c.json({ id }, 200)` の直前に次を入れる。

```ts
  c.executionCtx.waitUntil(notifySlack(c.env, recording))
```

`unparsed` の分岐でも、`insertRecording` の直後・`return` の直前に同じように入れる。渡すのはその分岐で組み立てた録音オブジェクトなので、分岐内でオブジェクトを一度変数 (`const unparsedRecording: Recording = { ... }`) に束ねてから `insertRecording` と `notifySlack` の両方に渡す形に整える。

- [ ] **Step 5: Webhook 経由でも通知が飛ぶことをテストする**

`test/webhook.test.ts` の先頭に次を足し、既存のテストが Slack へのリクエストで落ちないようにする。

```ts
import { fetchMock } from 'cloudflare:test'
import { beforeAll, beforeEach } from 'vitest'

beforeAll(() => {
  fetchMock.activate()
  fetchMock.disableNetConnect()
})

beforeEach(() => {
  fetchMock
    .get('https://hooks.slack.example')
    .intercept({ path: '/services/test', method: 'POST' })
    .reply(200, 'ok')
    .persist()
})
```

同じ 6 行を `test/webhook-unparsed.test.ts` にも足す。

- [ ] **Step 6: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS (全ファイル)

- [ ] **Step 7: コミットする**

```bash
git add src/slack.ts src/webhook.ts test/slack.test.ts test/webhook.test.ts test/webhook-unparsed.test.ts
git commit -m "feat: 録音を受け取ったら Slack に通知する"
```

---

### Task 7: 閲覧 UI (Basic 認証 + 一覧 + 詳細)

**Files:**
- Create: `src/views.tsx`, `test/ui.test.ts`
- Modify: `src/index.ts`, `src/auth.ts`
- Test: `test/ui.test.ts`

**Interfaces:**
- Consumes: `listRecordings` / `getRecording` (Task 2), `Recording` / `Env`
- Produces:
  - `src/auth.ts` に `dashboardAuth` を追加: `MiddlewareHandler<{ Bindings: Env }>`
  - `src/views.tsx` に `IndexPage({ recordings, page }: { recordings: Recording[]; page: number })` と `DetailPage({ recording }: { recording: Recording })`

Basic 認証の値はリクエスト時にしか取れないので、`basicAuth` をリクエストごとに組み立てて呼ぶ。

- [ ] **Step 1: 失敗するテストを書く**

`test/ui.test.ts`:

```ts
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import app from '../src/index'
import { insertRecording } from '../src/db'
import type { Recording } from '../src/types'

const CREDS = `Basic ${btoa('admin:test-password')}`

const base: Recording = {
  id: 'ui-1',
  recorded_at: 1755000000000,
  client: 'ring',
  transcription: '牛乳を買う',
  audio_key: null,
  audio_size: null,
  audio_content_type: null,
  status: 'ok',
  raw_headers: '{"authorization":"[masked]"}',
  raw_fields: '{"names":["client"],"values":{"client":"ring"}}',
  raw_body_key: null,
  notify_error: null,
  created_at: 1755000001000,
}

async function get(path: string, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext()
  const res = await app.fetch(new Request(`https://index01.test${path}`, { headers }), env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

describe('閲覧 UI', () => {
  it('認証なしの一覧は 401', async () => {
    const res = await get('/')
    expect(res.status).toBe(401)
  })

  it('認証なしの詳細は 401', async () => {
    const res = await get('/r/ui-1')
    expect(res.status).toBe(401)
  })

  it('一覧に文字起こしの冒頭が出る', async () => {
    await insertRecording(env.DB, { ...base, id: 'ui-list' })

    const res = await get('/', { authorization: CREDS })
    expect(res.status).toBe(200)

    const html = await res.text()
    expect(html).toContain('牛乳を買う')
    expect(html).toContain('/r/ui-list')
  })

  it('詳細に文字起こし全文と生データが出る', async () => {
    await insertRecording(env.DB, { ...base, id: 'ui-detail', transcription: '詳細ページの本文' })

    const res = await get('/r/ui-detail', { authorization: CREDS })
    expect(res.status).toBe(200)

    const html = await res.text()
    expect(html).toContain('詳細ページの本文')
    expect(html).toContain('[masked]')
  })

  it('存在しない詳細は 404', async () => {
    const res = await get('/r/missing', { authorization: CREDS })
    expect(res.status).toBe(404)
  })

  it('音声があれば audio 要素を出す', async () => {
    await insertRecording(env.DB, {
      ...base,
      id: 'ui-audio',
      audio_key: 'audio/ui-audio.m4a',
      audio_size: 1024,
      audio_content_type: 'audio/mp4',
    })

    const res = await get('/r/ui-audio', { authorization: CREDS })
    const html = await res.text()
    expect(html).toContain('<audio')
    expect(html).toContain('/r/ui-audio/audio')
  })
})
```

- [ ] **Step 2: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (ルートが存在せず 404 が返る)

- [ ] **Step 3: `src/auth.ts` に `dashboardAuth` を足す**

```ts
import { basicAuth } from 'hono/basic-auth'
import type { MiddlewareHandler } from 'hono'
import type { Env } from './types'

export const dashboardAuth: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const middleware = basicAuth({
    username: c.env.DASHBOARD_USER,
    password: c.env.DASHBOARD_PASSWORD,
  })
  return middleware(c, next)
}
```

- [ ] **Step 4: `src/views.tsx` を書く**

```tsx
import type { Recording } from './types'

const style = `
  body { font-family: system-ui, sans-serif; margin: 0 auto; max-width: 720px; padding: 16px; line-height: 1.6; }
  a { color: #0b62d0; }
  .item { border-bottom: 1px solid #ddd; padding: 12px 0; }
  .meta { color: #666; font-size: 0.85em; }
  pre { background: #f5f5f5; padding: 12px; overflow-x: auto; white-space: pre-wrap; word-break: break-all; }
`

function jst(unixMs: number | null): string {
  if (unixMs === null) return '不明'
  return new Date(unixMs).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })
}

function Layout({ title, children }: { title: string; children: unknown }) {
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <style>{style}</style>
      </head>
      <body>{children}</body>
    </html>
  )
}

export function IndexPage({ recordings, page }: { recordings: Recording[]; page: number }) {
  return (
    <Layout title="Index01 Recordings">
      <h1>Index01 Recordings</h1>
      {recordings.length === 0 && <p>まだ録音がありません。</p>}
      {recordings.map((r) => (
        <div class="item">
          <div>
            <a href={`/r/${r.id}`}>{r.transcription ? r.transcription.slice(0, 80) : '(文字起こしなし)'}</a>
          </div>
          <div class="meta">
            {jst(r.recorded_at)} / {r.client ?? '不明'}
            {r.audio_key ? ' / 音声あり' : ''}
            {r.status === 'unparsed' ? ' / パース不能' : ''}
          </div>
        </div>
      ))}
      <p>
        {page > 0 && <a href={`/?page=${page - 1}`}>前のページ</a>}{' '}
        {recordings.length === 50 && <a href={`/?page=${page + 1}`}>次のページ</a>}
      </p>
    </Layout>
  )
}

export function DetailPage({ recording }: { recording: Recording }) {
  return (
    <Layout title="Recording">
      <p>
        <a href="/">一覧に戻る</a>
      </p>
      <h1>{jst(recording.recorded_at)}</h1>
      <div class="meta">
        client: {recording.client ?? '不明'} / status: {recording.status} / 受信:{' '}
        {jst(recording.created_at)}
      </div>

      {recording.audio_key && (
        <p>
          <audio controls src={`/r/${recording.id}/audio`}></audio>
        </p>
      )}

      <h2>文字起こし</h2>
      <pre>{recording.transcription ?? '(なし)'}</pre>

      {recording.notify_error && (
        <>
          <h2>通知エラー</h2>
          <pre>{recording.notify_error}</pre>
        </>
      )}

      <h2>受信ヘッダ</h2>
      <pre>{recording.raw_headers}</pre>

      <h2>受信フィールド</h2>
      <pre>{recording.raw_fields}</pre>

      {recording.raw_body_key && (
        <p>
          パースできなかった生ボディ: <code>{recording.raw_body_key}</code>
        </p>
      )}
    </Layout>
  )
}
```

- [ ] **Step 5: `src/index.ts` にルートを足す**

```ts
import { Hono } from 'hono'
import { handleWebhook } from './webhook'
import { dashboardAuth } from './auth'
import { listRecordings, getRecording } from './db'
import { IndexPage, DetailPage } from './views'
import type { Env } from './types'

const PER_PAGE = 50

const app = new Hono<{ Bindings: Env }>()

app.get('/health', (c) => c.json({ ok: true }))
app.post('/webhook', handleWebhook)

app.use('/', dashboardAuth)
app.use('/r/*', dashboardAuth)

app.get('/', async (c) => {
  const page = Math.max(0, Number(c.req.query('page') ?? '0') || 0)
  const recordings = await listRecordings(c.env.DB, PER_PAGE, page * PER_PAGE)
  return c.html(<IndexPage recordings={recordings} page={page} />)
})

app.get('/r/:id', async (c) => {
  const recording = await getRecording(c.env.DB, c.req.param('id'))
  if (!recording) return c.notFound()
  return c.html(<DetailPage recording={recording} />)
})

export default app
```

`src/index.ts` は JSX を書くので `src/index.tsx` にリネームし、`wrangler.jsonc` の `main` を `src/index.tsx` に、テストの import を `../src/index` のまま (拡張子なしで解決される) にしておく。

```bash
git mv src/index.ts src/index.tsx
```

- [ ] **Step 6: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS

- [ ] **Step 7: コミットする**

```bash
git add src/views.tsx src/index.tsx src/auth.ts wrangler.jsonc test/ui.test.ts
git commit -m "feat: 録音の一覧と詳細を見られる画面を追加する"
```

---

### Task 8: 音声のストリーム配信 (Range 対応)

**Files:**
- Modify: `src/index.tsx`
- Test: `test/audio.test.ts`

**Interfaces:**
- Consumes: `getRecording` (Task 2), `dashboardAuth` (Task 7)
- Produces: `GET /r/:id/audio`

R2 の `get` は `range` と `onlyIf` にリクエストヘッダをそのまま渡せる。Range 付きなら 206 を返す。

- [ ] **Step 1: 失敗するテストを書く**

`test/audio.test.ts`:

```ts
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect, beforeAll } from 'vitest'
import app from '../src/index'
import { insertRecording } from '../src/db'
import type { Recording } from '../src/types'

const CREDS = `Basic ${btoa('admin:test-password')}`

const base: Recording = {
  id: 'audio-1',
  recorded_at: 1755000000000,
  client: 'ring',
  transcription: null,
  audio_key: 'audio/audio-1.m4a',
  audio_size: 8,
  audio_content_type: 'audio/mp4',
  status: 'ok',
  raw_headers: '{}',
  raw_fields: '{}',
  raw_body_key: null,
  notify_error: null,
  created_at: 1755000001000,
}

beforeAll(async () => {
  await insertRecording(env.DB, base)
  await insertRecording(env.DB, { ...base, id: 'audio-none', audio_key: null, audio_size: null })
  await env.BUCKET.put('audio/audio-1.m4a', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
    httpMetadata: { contentType: 'audio/mp4' },
  })
})

async function get(path: string, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext()
  const res = await app.fetch(new Request(`https://index01.test${path}`, { headers }), env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

describe('GET /r/:id/audio', () => {
  it('認証なしは 401', async () => {
    expect((await get('/r/audio-1/audio')).status).toBe(401)
  })

  it('全体を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('audio/mp4')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  })

  it('Range 付きなら 206 と content-range を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=0-3' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 0-3/8')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
  })

  it('音声がない録音は 404', async () => {
    expect((await get('/r/audio-none/audio', { authorization: CREDS })).status).toBe(404)
  })
})
```

- [ ] **Step 2: テストを走らせて失敗を確認する**

Run: `npm test`
Expected: FAIL (`/r/:id/audio` が未実装で 404 か、Range が効かない)

- [ ] **Step 3: `src/index.tsx` にルートを足す**

`app.get('/r/:id', ...)` の**前**に置く。Hono は登録順でマッチするので、より具体的なパスを先に書く。

```tsx
app.get('/r/:id/audio', async (c) => {
  const recording = await getRecording(c.env.DB, c.req.param('id'))
  if (!recording?.audio_key) return c.notFound()

  const object = await c.env.BUCKET.get(recording.audio_key, {
    range: c.req.raw.headers,
    onlyIf: c.req.raw.headers,
  })
  if (!object) return c.notFound()

  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set('etag', object.httpEtag)
  headers.set('accept-ranges', 'bytes')

  if (!('body' in object)) {
    return new Response(null, { status: 304, headers })
  }

  if (object.range && 'offset' in object.range && 'length' in object.range) {
    const start = object.range.offset ?? 0
    const end = start + (object.range.length ?? object.size) - 1
    headers.set('content-range', `bytes ${start}-${end}/${object.size}`)
    return new Response(object.body, { status: 206, headers })
  }

  return new Response(object.body, { status: 200, headers })
})
```

- [ ] **Step 4: テストを走らせて通ることを確認する**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: 型チェックを走らせる**

Run: `npm run typecheck`
Expected: エラーなし

- [ ] **Step 6: コミットする**

```bash
git add src/index.tsx test/audio.test.ts
git commit -m "feat: 音声を Range 対応でストリーム配信する"
```

---

### Task 9: リソース作成・デプロイ・README

**Files:**
- Create: `README.md`
- Modify: `wrangler.jsonc`
- Test: 実デプロイ後の手動確認

**Interfaces:**
- Consumes: これまでの全タスク
- Produces: 動いている Worker と、Index01 に設定できる Webhook URL

- [ ] **Step 1: D1 と R2 を作る**

```bash
npx wrangler d1 create index01
npx wrangler r2 bucket create index01
```

`d1 create` が出力する `database_id` を `wrangler.jsonc` の該当箇所に貼る。

- [ ] **Step 2: マイグレーションを本番に適用する**

```bash
npm run migrate:remote
```

- [ ] **Step 3: シークレットを登録する**

`WEBHOOK_TOKEN` は推測されない値にする。

```bash
openssl rand -hex 32   # この出力を WEBHOOK_TOKEN に使う
npx wrangler secret put WEBHOOK_TOKEN
npx wrangler secret put DASHBOARD_USER
npx wrangler secret put DASHBOARD_PASSWORD
npx wrangler secret put SLACK_WEBHOOK_URL
```

- [ ] **Step 4: デプロイして URL を確認する**

```bash
npm run deploy
```

出力された `https://index01.<account>.workers.dev` を控える。

- [ ] **Step 5: `PUBLIC_BASE_URL` を実 URL に直して再デプロイする**

`wrangler.jsonc` の `vars.PUBLIC_BASE_URL` を Step 4 の URL にしてから、もう一度 `npm run deploy`。

- [ ] **Step 6: 疎通を確認する**

```bash
curl -s https://index01.<account>.workers.dev/health
# {"ok":true}

curl -s -o /dev/null -w '%{http_code}\n' \
  -X POST https://index01.<account>.workers.dev/webhook \
  -F 'recordedAt=1755000000000' -F 'client=ring' -F 'transcription=疎通確認'
# 401 (トークンなしなので)

curl -s -X POST https://index01.<account>.workers.dev/webhook \
  -H "Authorization: Bearer $WEBHOOK_TOKEN" \
  -F 'recordedAt=1755000000000' -F 'client=ring' -F 'transcription=疎通確認'
# {"id":"..."}
```

Slack に通知が届き、ブラウザで一覧に出ることを確認する。

- [ ] **Step 7: `README.md` を書く**

内容は次を含める。

- 何をするアプリか (Index01 の Webhook を受けて保存・通知・閲覧する)
- 仕様の出典 URL: `https://help.repebble.com/en/articles/15724406-index-advanced-features-mcp-webhook`
- セットアップ手順 (`npm ci` / `cp .dev.vars.example .dev.vars` / `npm run migrate:local` / `npm run dev`)
- テストの走らせ方 (`npm test` / `npm run typecheck`)
- デプロイ手順 (Step 1 から Step 5 まで)
- Index01 アプリ側の設定内容:
  - Webhook URL: `https://index01.<account>.workers.dev/webhook`
  - Header: `Authorization` / `Bearer <WEBHOOK_TOKEN>`
  - Send: 用途に応じて選ぶ (両方を送ると音声も残る)
- エンドポイント一覧

- [ ] **Step 8: 実機から 1 回送って確認する**

Index01 の設定に上の値を入れて保存し、実際に録音してみる。一覧に出て Slack に通知が来ることを確認する。
`raw_fields` と `raw_headers` を詳細ページで見て、ドキュメントにないフィールドやヘッダが来ていないかを確かめる。来ていたらメモに残し、必要なら別タスクとして扱う。

- [ ] **Step 9: コミットする**

```bash
git add README.md wrangler.jsonc
git commit -m "docs: セットアップとデプロイ手順を README に書く"
```

---

## 完了の定義

- `npm test` が全部通る
- `npm run typecheck` がエラーなし
- 実機の Index01 から送った録音が、Slack に通知され、UI で再生・閲覧できる
- リポジトリにシークレットが含まれていない
