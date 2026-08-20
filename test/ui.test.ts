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
    expect(html.trimStart().toLowerCase()).toMatch(/^<!doctype html>/)
    expect(html).toContain('牛乳を買う')
    expect(html).toContain('/r/ui-list')
  })

  it('詳細に文字起こし全文と生データが出る', async () => {
    await insertRecording(env.DB, { ...base, id: 'ui-detail', transcription: '詳細ページの本文' })

    const res = await get('/r/ui-detail', { authorization: CREDS })
    expect(res.status).toBe(200)

    const html = await res.text()
    expect(html.trimStart().toLowerCase()).toMatch(/^<!doctype html>/)
    expect(html).toContain('詳細ページの本文')
    expect(html).toContain('[masked]')
  })

  it('存在しない詳細は 404', async () => {
    const res = await get('/r/missing', { authorization: CREDS })
    expect(res.status).toBe(404)
  })

  it('生ボディがあればダウンロードリンクを出す', async () => {
    await insertRecording(env.DB, {
      ...base,
      id: 'ui-raw',
      transcription: null,
      status: 'unparsed',
      raw_body_key: 'raw/ui-raw.bin',
    })

    const res = await get('/r/ui-raw', { authorization: CREDS })
    const html = await res.text()
    expect(html).toContain('raw/ui-raw.bin')
    expect(html).toContain('/r/ui-raw/raw')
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
