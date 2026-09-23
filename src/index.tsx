import { Hono } from 'hono'
import { html } from 'hono/html'
import { handleWebhook } from './webhook'
import { handleTranscriptions } from './api'
import { dashboardAuth } from './auth'
import { listRecordings, getRecording } from './db'
import { IndexPage, DetailPage } from './views'
import { PER_PAGE } from './constants'
import type { Env } from './types'

const app = new Hono<{ Bindings: Env }>()

// `?page=` は数値化して安全な非負整数に丸める。Infinity や NaN、小数はそのまま
// D1 の bind に渡すとエラーになったり半端なオフセットになったりするため、
// 有限でない値は 0 に、小数は切り捨てる。
function parsePage(raw: string | undefined): number {
  const n = Number(raw ?? '0')
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.floor(n))
}

// R2Range は { offset, length? } | { offset?, length } | { suffix } のいずれか。
// どの形でも Content-Range に使う [start, end] (両端含む) を算出する。
function resolveRange(range: R2Range, size: number): { start: number; end: number } {
  // 実行時の R2Range は 3 形状すべてのキーを持ちうるが、使われない側は値が
  // undefined になっているだけなので、型上の判別ユニオンではなく値の有無で判定する。
  const { offset, length, suffix } = range as { offset?: number; length?: number; suffix?: number }
  if (typeof suffix === 'number') {
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = offset ?? 0
  const end = typeof length === 'number' ? start + length - 1 : size - 1
  return { start, end }
}

// Range ヘッダを解釈し、リクエストされた範囲が充足可能かどうかを判定する。
// - ヘッダ自体が `bytes=start-end` 構文でなければ無視する (null: 通常の 200 応答)
// - start > end の逆転レンジも構文として無効なので無視する (null: 通常の 200 応答。
//   RFC 9110 §14.1.1 は無効な Range ヘッダを無視するよう定める)
// - 開始位置がオブジェクトサイズ以上、または suffix が 0 以下なら充足不可 (false: 416)
// - それ以外は充足可能 (true: 206。実際の範囲は R2 が返す object.range を使う。
//   end がオブジェクトサイズを超える場合も R2 側で残りバイト数にクランプされる)
function isSatisfiableRange(rangeHeader: string, size: number): boolean | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match || (match[1] === '' && match[2] === '')) return null

  const [, startStr, endStr] = match
  if (startStr === '') {
    return Number(endStr) > 0
  }
  const start = Number(startStr)
  if (endStr !== '' && Number(endStr) < start) return null

  return start >= 0 && start < size
}

app.get('/health', (c) => c.json({ ok: true }))
app.post('/webhook', handleWebhook)
app.get('/api/transcriptions', handleTranscriptions)

app.use('/', dashboardAuth)
app.use('/r/*', dashboardAuth)

app.get('/', async (c) => {
  const page = parsePage(c.req.query('page'))
  // 次ページの有無を判定するため PER_PAGE + 1 件取得し、表示は PER_PAGE 件に切り詰める。
  // こうしないと総件数がちょうど PER_PAGE の倍数のとき、空の次ページへのリンクが出てしまう。
  const rows = await listRecordings(c.env.DB, PER_PAGE + 1, page * PER_PAGE)
  const hasNext = rows.length > PER_PAGE
  const recordings = rows.slice(0, PER_PAGE)
  return c.html(html`<!doctype html>${<IndexPage recordings={recordings} page={page} hasNext={hasNext} />}`)
})

app.get('/r/:id/audio', async (c) => {
  const recording = await getRecording(c.env.DB, c.req.param('id'))
  if (!recording?.audio_key) return c.notFound()

  const rangeHeader = c.req.raw.headers.get('range')

  let object: R2ObjectBody | R2Object | null
  try {
    object = await c.env.BUCKET.get(recording.audio_key, {
      range: c.req.raw.headers,
      onlyIf: c.req.raw.headers,
    })
  } catch (error) {
    // 実運用の R2 は、事前の isSatisfiableRange チェックをすり抜けた充足不可能な Range に対して
    // 例外を投げることがある (ローカルのシミュレータはオブジェクトを返すだけなので再現しない)。
    // Range 指定時に限り 416 として扱い、それ以外の失敗はそのまま投げ直して隠さない。
    if (!rangeHeader) throw error
    const head = await c.env.BUCKET.head(recording.audio_key)
    if (!head) throw error
    const headers = new Headers()
    headers.set('content-range', `bytes */${head.size}`)
    headers.set('x-content-type-options', 'nosniff')
    return new Response(null, { status: 416, headers })
  }
  if (!object) return c.notFound()

  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set('etag', object.httpEtag)
  headers.set('accept-ranges', 'bytes')
  headers.set('x-content-type-options', 'nosniff')

  if (!('body' in object)) {
    return new Response(null, { status: 304, headers })
  }

  const satisfiable = rangeHeader ? isSatisfiableRange(rangeHeader, object.size) : null

  if (satisfiable === false) {
    headers.set('content-range', `bytes */${object.size}`)
    return new Response(null, { status: 416, headers })
  }

  if (satisfiable === true && object.range) {
    const { start, end } = resolveRange(object.range, object.size)
    headers.set('content-range', `bytes ${start}-${end}/${object.size}`)
    return new Response(object.body, { status: 206, headers })
  }

  return new Response(object.body, { status: 200, headers })
})

app.get('/r/:id/raw', async (c) => {
  const recording = await getRecording(c.env.DB, c.req.param('id'))
  if (!recording?.raw_body_key) return c.notFound()

  const object = await c.env.BUCKET.get(recording.raw_body_key)
  if (!object) return c.notFound()

  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set('etag', object.httpEtag)
  headers.set('x-content-type-options', 'nosniff')
  headers.set('content-disposition', `attachment; filename="${recording.id}.bin"`)

  return new Response(object.body, { status: 200, headers })
})

app.get('/r/:id', async (c) => {
  const recording = await getRecording(c.env.DB, c.req.param('id'))
  if (!recording) return c.notFound()
  return c.html(html`<!doctype html>${<DetailPage recording={recording} />}`)
})

export default app
