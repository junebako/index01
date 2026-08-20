import type { Context } from 'hono'
import { verifyBearerToken } from './auth'
import { insertRecording } from './db'
import { notifySlack } from './slack'
import type { Env, Recording } from './types'

function maskHeaders(headers: Headers): string {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key] = key.toLowerCase() === 'authorization' ? '[masked]' : value
  })
  return JSON.stringify(out)
}

// 送信元が名乗る Content-Type をそのまま R2 に保存して配信すると、text/html などを
// 宣言されたときに同一オリジンから任意の HTML が返ってしまう (stored XSS)。
// audio/* を名乗る場合だけ信用し、それ以外はデフォルトにフォールバックする。
function normalizeAudioContentType(declared: string): string {
  return declared.toLowerCase().startsWith('audio/') ? declared : 'audio/mp4'
}

function parseRecordedAt(value: string | null): number | null {
  if (value === null) return null
  if (!/^-?\d+$/.test(value)) return null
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

    const unparsedRecording: Recording = {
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
    }

    await insertRecording(c.env.DB, unparsedRecording)

    c.executionCtx.waitUntil(notifySlack(c.env, unparsedRecording))

    return c.json({ id, status: 'unparsed' }, 200)
  }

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
    audioContentType = normalizeAudioContentType(audio.type)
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

  c.executionCtx.waitUntil(notifySlack(c.env, recording))

  return c.json({ id }, 200)
}
