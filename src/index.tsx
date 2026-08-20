import { Hono } from 'hono'
import { handleWebhook } from './webhook'
import { dashboardAuth } from './auth'
import { listRecordings, getRecording } from './db'
import { IndexPage, DetailPage } from './views'
import type { Env } from './types'

const PER_PAGE = 50

const app = new Hono<{ Bindings: Env }>()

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

app.use('/', dashboardAuth)
app.use('/r/*', dashboardAuth)

app.get('/', async (c) => {
  const page = Math.max(0, Number(c.req.query('page') ?? '0') || 0)
  const recordings = await listRecordings(c.env.DB, PER_PAGE, page * PER_PAGE)
  return c.html(<IndexPage recordings={recordings} page={page} />)
})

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

  const rangeHeader = c.req.raw.headers.get('range')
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

app.get('/r/:id', async (c) => {
  const recording = await getRecording(c.env.DB, c.req.param('id'))
  if (!recording) return c.notFound()
  return c.html(<DetailPage recording={recording} />)
})

export default app
