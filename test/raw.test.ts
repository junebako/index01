import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect, beforeAll } from 'vitest'
import app from '../src/index'
import { insertRecording } from '../src/db'
import type { Recording } from '../src/types'

const CREDS = `Basic ${btoa('admin:test-password')}`

const base: Recording = {
  id: 'raw-1',
  recorded_at: null,
  client: null,
  transcription: null,
  audio_key: null,
  audio_size: null,
  audio_content_type: null,
  status: 'unparsed',
  raw_headers: '{}',
  raw_fields: '{}',
  raw_body_key: 'raw/raw-1.bin',
  notify_error: null,
  created_at: 1755000001000,
}

beforeAll(async () => {
  await insertRecording(env.DB, base)
  await insertRecording(env.DB, { ...base, id: 'raw-none', raw_body_key: null, status: 'ok' })
  await env.BUCKET.put('raw/raw-1.bin', new Uint8Array([10, 20, 30, 40]))
})

async function get(path: string, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext()
  const res = await app.fetch(new Request(`https://index01.test${path}`, { headers }), env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

describe('GET /r/:id/raw', () => {
  it('認証なしは 401', async () => {
    expect((await get('/r/raw-1/raw')).status).toBe(401)
  })

  it('保存された生バイト列をそのまま返す', async () => {
    const res = await get('/r/raw-1/raw', { authorization: CREDS })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(res.headers.get('content-disposition')).toContain('raw-1')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([10, 20, 30, 40]))
  })

  it('raw_body_key がない録音は 404', async () => {
    expect((await get('/r/raw-none/raw', { authorization: CREDS })).status).toBe(404)
  })

  it('存在しない録音は 404', async () => {
    expect((await get('/r/does-not-exist/raw', { authorization: CREDS })).status).toBe(404)
  })
})
