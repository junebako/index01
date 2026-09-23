import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import app from '../src/index'
import { insertRecording } from '../src/db'
import type { Recording } from '../src/types'

const AUTH = 'Bearer test-api-token'

const base: Recording = {
  id: 'api-base',
  recorded_at: null,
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
  created_at: 0,
}

// JST の日時文字列を epoch ミリ秒に変換する
function jst(datetime: string): number {
  return Date.parse(`${datetime}+09:00`)
}

async function insert(overrides: Partial<Recording> & { id: string }) {
  await insertRecording(env.DB, { ...base, ...overrides })
}

async function get(path: string, authorization: string | null = AUTH) {
  const headers = new Headers()
  if (authorization) headers.set('authorization', authorization)
  const ctx = createExecutionContext()
  const res = await app.fetch(new Request(`https://index01.test${path}`, { headers }), env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

async function ids(path: string): Promise<string[]> {
  const res = await get(path)
  expect(res.status).toBe(200)
  const body = await res.json<{ items: { id: string }[] }>()
  return body.items.map((item) => item.id)
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM recordings').run()
})

describe('GET /api/transcriptions の認証', () => {
  it('Authorization ヘッダがなければ 401', async () => {
    expect((await get('/api/transcriptions', null)).status).toBe(401)
  })

  it('トークンが違えば 401', async () => {
    expect((await get('/api/transcriptions', 'Bearer wrong')).status).toBe(401)
  })

  it('Webhook 用のトークンでは読めない', async () => {
    expect((await get('/api/transcriptions', 'Bearer test-token')).status).toBe(401)
  })

  it('ダッシュボードの Basic 認証では読めない', async () => {
    const res = await get('/api/transcriptions', `Basic ${btoa('admin:test-password')}`)
    expect(res.status).toBe(401)
  })
})

describe('GET /api/transcriptions (新着 n 件)', () => {
  it('文字起こしのある録音だけを新しい順に返す', async () => {
    await insert({ id: 'old', transcription: '古いメモ', created_at: 1 })
    await insert({ id: 'audio-only', transcription: null, created_at: 2 })
    await insert({ id: 'empty', transcription: '', created_at: 3 })
    await insert({ id: 'new', transcription: '新しいメモ', created_at: 4 })

    expect(await ids('/api/transcriptions')).toEqual(['new', 'old'])
  })

  it('各要素に id・日時・全文・詳細ページの URL を含める', async () => {
    const text = 'あ'.repeat(500)
    await insert({ id: 'rec-1', transcription: text, recorded_at: 1000, created_at: 2000 })

    const res = await get('/api/transcriptions')
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({
      items: [
        {
          id: 'rec-1',
          recorded_at: 1000,
          created_at: 2000,
          transcription: text,
          url: 'https://index01.test/r/rec-1',
        },
      ],
    })
  })

  it('limit 省略時は 20 件', async () => {
    for (let i = 1; i <= 25; i++) await insert({ id: `r${i}`, transcription: 'メモ', created_at: i })
    expect(await ids('/api/transcriptions')).toHaveLength(20)
  })

  it('limit で件数を指定できる', async () => {
    for (let i = 1; i <= 5; i++) await insert({ id: `r${i}`, transcription: 'メモ', created_at: i })
    expect(await ids('/api/transcriptions?limit=3')).toEqual(['r5', 'r4', 'r3'])
  })

  it('limit の上限は 100', async () => {
    for (let i = 1; i <= 105; i++) await insert({ id: `r${i}`, transcription: 'メモ', created_at: i })
    expect(await ids('/api/transcriptions?limit=1000')).toHaveLength(100)
  })

  it('limit が数値でなければ既定の 20 件', async () => {
    for (let i = 1; i <= 25; i++) await insert({ id: `r${i}`, transcription: 'メモ', created_at: i })
    expect(await ids('/api/transcriptions?limit=abc')).toHaveLength(20)
  })

  it('limit が 1 未満なら 1 件、小数は切り捨て', async () => {
    for (let i = 1; i <= 5; i++) await insert({ id: `r${i}`, transcription: 'メモ', created_at: i })
    expect(await ids('/api/transcriptions?limit=0')).toEqual(['r5'])
    expect(await ids('/api/transcriptions?limit=2.9')).toEqual(['r5', 'r4'])
  })
})

describe('GET /api/transcriptions?since=&until= (期間内の全件)', () => {
  const since = jst('2026-09-21T00:00:00')
  const until = jst('2026-09-22T00:00:00')
  const range = `since=${since}&until=${until}`

  it('since 以上 until 未満に録音されたものを古い順に全件返す', async () => {
    await insert({ id: 'before', transcription: '前', recorded_at: since - 1 })
    await insert({ id: 'last', transcription: '最後', recorded_at: until - 1 })
    await insert({ id: 'first', transcription: '最初', recorded_at: since })
    await insert({ id: 'at-until', transcription: 'until ちょうど', recorded_at: until })

    expect(await ids(`/api/transcriptions?${range}`)).toEqual(['first', 'last'])
  })

  it('since だけならそれ以降すべて', async () => {
    await insert({ id: 'before', transcription: '前', recorded_at: since - 1 })
    await insert({ id: 'after', transcription: '後', recorded_at: until + 1 })
    expect(await ids(`/api/transcriptions?since=${since}`)).toEqual(['after'])
  })

  it('until だけならそれより前すべて', async () => {
    await insert({ id: 'before', transcription: '前', recorded_at: since - 1 })
    await insert({ id: 'after', transcription: '後', recorded_at: until })
    expect(await ids(`/api/transcriptions?until=${until}`)).toEqual(['before'])
  })

  it('20 件を超えても limit に関係なく全件返す', async () => {
    for (let i = 0; i < 25; i++) {
      await insert({ id: `d${i}`, transcription: 'メモ', recorded_at: since + i })
    }
    expect(await ids(`/api/transcriptions?${range}&limit=3`)).toHaveLength(25)
  })

  it('recorded_at がなければ created_at で判定する', async () => {
    await insert({ id: 'no-recorded-at', transcription: 'メモ', created_at: since + 1 })
    expect(await ids(`/api/transcriptions?${range}`)).toEqual(['no-recorded-at'])
  })

  it('受信が until 以降にずれても録音時刻で判定する', async () => {
    await insert({ id: 'midnight', transcription: 'メモ', recorded_at: until - 1, created_at: until + 1 })
    expect(await ids(`/api/transcriptions?${range}`)).toEqual(['midnight'])
    expect(await ids(`/api/transcriptions?since=${until}`)).toEqual([])
  })

  it('文字起こしのない録音は含めない', async () => {
    await insert({ id: 'audio-only', transcription: null, recorded_at: since })
    expect(await ids(`/api/transcriptions?${range}`)).toEqual([])
  })

  it('該当がなければ空配列', async () => {
    const res = await get(`/api/transcriptions?${range}`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ items: [] })
  })

  it.each(['abc', '1.5', '1e12', '2026-09-21', ''])('since=%s は 400', async (value) => {
    expect((await get(`/api/transcriptions?since=${value}`)).status).toBe(400)
  })

  it.each(['abc', '1.5', ''])('until=%s は 400', async (value) => {
    expect((await get(`/api/transcriptions?until=${value}`)).status).toBe(400)
  })

  it('since >= until は 400', async () => {
    expect((await get(`/api/transcriptions?since=${until}&until=${since}`)).status).toBe(400)
    expect((await get(`/api/transcriptions?since=${since}&until=${since}`)).status).toBe(400)
  })
})
