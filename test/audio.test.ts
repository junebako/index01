import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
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
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  })

  it('Range 付きなら 206 と content-range を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=0-3' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 0-3/8')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
  })

  it('末尾までの Range も正しい content-range を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=5-' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 5-7/8')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([6, 7, 8]))
  })

  it('末尾からの suffix Range も正しい content-range を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=-3' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 5-7/8')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([6, 7, 8]))
  })

  it('全体をカバーする Range でも正しい content-range を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=0-7' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 0-7/8')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  })

  it('範囲外の Range は 416 と content-range を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=999999-' })
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe('bytes */8')
  })

  it('end がサイズを超える Range はクランプされた content-range を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=0-100' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 0-7/8')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  })

  it('逆転レンジ (start > end) は無視されて 200 で全体を返す', async () => {
    const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=5-3' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-range')).toBeNull()
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  })

  it('音声がない録音は 404', async () => {
    expect((await get('/r/audio-none/audio', { authorization: CREDS })).status).toBe(404)
  })

  it('存在しない録音は 404', async () => {
    expect((await get('/r/does-not-exist/audio', { authorization: CREDS })).status).toBe(404)
  })

  describe('R2 が Range 不能で例外を投げる場合 (実運用の R2 で観測された挙動)', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('Range 指定時に BUCKET.get が例外を投げても、事前判定と同じ 416 で応答する', async () => {
      vi.spyOn(env.BUCKET, 'get').mockRejectedValueOnce(new Error('Range Not Satisfiable'))

      const res = await get('/r/audio-1/audio', { authorization: CREDS, range: 'bytes=999999-' })
      expect(res.status).toBe(416)
      expect(res.headers.get('content-range')).toBe('bytes */8')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    })

    it('Range 指定がないのに BUCKET.get が例外を投げた場合は 416 に倒さず素通りさせる', async () => {
      vi.spyOn(env.BUCKET, 'get').mockRejectedValueOnce(new Error('boom'))

      const res = await get('/r/audio-1/audio', { authorization: CREDS })
      // 416 (Range 不能扱い) にはならない。Hono の既定のエラーハンドラが 500 として処理する。
      expect(res.status).not.toBe(416)
      expect(res.status).toBe(500)
    })
  })
})
