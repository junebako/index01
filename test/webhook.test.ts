import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import app from '../src/index'
import { getRecording } from '../src/db'

const TOKEN = 'test-token'

let slackCalls: { url: string; init: RequestInit }[] = []

beforeEach(() => {
  slackCalls = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    slackCalls.push({ url: String(url), init })
    return new Response('ok', { status: 200 })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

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

async function countRecordings(): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) as count FROM recordings').first<{ count: number }>()
  return row?.count ?? 0
}

async function countAudioObjects(): Promise<number> {
  const list = await env.BUCKET.list({ prefix: 'audio/' })
  return list.objects.length
}

describe('POST /webhook', () => {
  it('トークンがなければ 401 で D1 にも R2 にも何も保存しない', async () => {
    const form = new FormData()
    form.set('recordedAt', '1755000000000')
    form.set('client', 'ring')
    form.set('audio', new File([new Uint8Array([1, 2, 3, 4])], 'rec.m4a', { type: 'audio/mp4' }))

    const before = { rows: await countRecordings(), objects: await countAudioObjects() }

    const res = await send(
      new Request('https://index01.test/webhook', { method: 'POST', body: form }),
    )

    expect(res.status).toBe(401)
    expect(await countRecordings()).toBe(before.rows)
    expect(await countAudioObjects()).toBe(before.objects)
  })

  it('トークンが違えば 401 で D1 にも R2 にも何も保存しない', async () => {
    const form = new FormData()
    form.set('client', 'ring')
    form.set('audio', new File([new Uint8Array([5, 6])], 'rec.m4a', { type: 'audio/mp4' }))

    const before = { rows: await countRecordings(), objects: await countAudioObjects() }

    const res = await send(post(form, { headers: { authorization: 'Bearer wrong-token' } }))

    expect(res.status).toBe(401)
    expect(await countRecordings()).toBe(before.rows)
    expect(await countAudioObjects()).toBe(before.objects)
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

    // handleWebhook -> ctx.waitUntil(notifySlack(...)) の結線自体を確認する。
    expect(slackCalls).toHaveLength(1)
    expect(slackCalls[0].url).toBe('https://hooks.slack.example/services/test')
    const body = JSON.parse(slackCalls[0].init.body as string)
    expect(body.text).toBe('牛乳を買う')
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

  it('宣言された Content-Type が audio/* でなければ既定値にフォールバックする', async () => {
    const form = new FormData()
    form.set('client', 'ring')
    form.set(
      'audio',
      new File([new Uint8Array([1, 2, 3, 4])], 'rec.m4a', { type: 'text/html' }),
    )

    const res = await send(post(form))
    expect(res.status).toBe(200)

    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)
    expect(saved?.audio_content_type).not.toBe('text/html')
    expect(saved?.audio_content_type).toBe('audio/mp4')

    const audioRes = await send(
      new Request(`https://index01.test/r/${id}/audio`, {
        headers: { authorization: `Basic ${btoa('admin:test-password')}` },
      }),
    )
    expect(audioRes.headers.get('content-type')).not.toBe('text/html')
    expect(audioRes.headers.get('x-content-type-options')).toBe('nosniff')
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

  it('recordedAt が空文字列でも 200 で保存し、1970-01-01 にはしない', async () => {
    const form = new FormData()
    form.set('recordedAt', '')
    form.set('client', 'ring')

    const res = await send(post(form))
    expect(res.status).toBe(200)

    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)
    expect(saved?.recorded_at).toBeNull()
    expect(JSON.parse(saved!.raw_fields).values.recordedAt).toBe('')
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
