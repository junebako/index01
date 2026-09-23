import type { Context } from 'hono'
import { verifyBearerToken } from './auth'
import { listLatestTranscriptions, listTranscriptionsBetween } from './db'
import type { Env, Recording } from './types'

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

// 数値でなければ既定値に、範囲外は 1〜MAX_LIMIT に丸め、小数は切り捨てる
function parseLimit(raw: string | undefined): number {
  const n = Number(raw)
  if (raw === undefined || raw === '' || !Number.isFinite(n)) return DEFAULT_LIMIT
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(n)))
}

// since / until は epoch ミリ秒の整数だけを受け付ける。指定なしは undefined、不正な値は null。
function parseTimestamp(raw: string | undefined): number | undefined | null {
  if (raw === undefined) return undefined
  if (!/^-?\d+$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : null
}

function toItem(recording: Recording, origin: string) {
  return {
    id: recording.id,
    recorded_at: recording.recorded_at,
    created_at: recording.created_at,
    transcription: recording.transcription,
    url: `${origin}/r/${recording.id}`,
  }
}

export async function handleTranscriptions(c: Context<{ Bindings: Env }>): Promise<Response> {
  if (!verifyBearerToken(c.req.header('authorization'), c.env.API_TOKEN)) {
    return c.json({ error: 'unauthorized' }, 401)
  }

  c.header('cache-control', 'no-store')

  const since = parseTimestamp(c.req.query('since'))
  const until = parseTimestamp(c.req.query('until'))
  if (since === null || until === null) {
    return c.json({ error: 'since and until must be epoch milliseconds' }, 400)
  }
  if (since !== undefined && until !== undefined && since >= until) {
    return c.json({ error: 'since must be earlier than until' }, 400)
  }

  let recordings: Recording[]
  if (since !== undefined || until !== undefined) {
    recordings = await listTranscriptionsBetween(c.env.DB, since, until)
  } else {
    recordings = await listLatestTranscriptions(c.env.DB, parseLimit(c.req.query('limit')))
  }

  const origin = new URL(c.req.url).origin
  return c.json({ items: recordings.map((recording) => toItem(recording, origin)) })
}
