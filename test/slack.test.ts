import { env } from 'cloudflare:test'
import { describe, it, expect, afterEach, vi } from 'vitest'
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

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildSlackText', () => {
  it('文字起こしがあれば本文に含める', () => {
    const text = buildSlackText({ ...base, transcription: '牛乳を買う' })
    expect(text).toContain('牛乳を買う')
    expect(text).not.toMatch(/https?:\/\//)
  })

  it('300 文字を超える文字起こしは切り詰める', () => {
    const text = buildSlackText({ ...base, transcription: 'あ'.repeat(400) })
    expect(text).toContain('あ'.repeat(300))
    expect(text).not.toContain('あ'.repeat(301))
    expect(text).toContain('...')
  })

  it('音声のみなら容量を出す', () => {
    const text = buildSlackText({ ...base, audio_key: 'audio/slack-1.m4a', audio_size: 2048 })
    expect(text).toContain('音声のみ')
    expect(text).toContain('2 KB')
  })

  it('unparsed ならその旨を出す', () => {
    const text = buildSlackText({ ...base, status: 'unparsed' })
    expect(text).toContain('パースできませんでした')
    expect(text).not.toMatch(/https?:\/\//)
  })
})

describe('notifySlack', () => {
  it('成功時は Slack の Incoming Webhook に正しい内容を POST する', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
      calls.push({ url: String(url), init })
      return new Response('ok', { status: 200 })
    })

    await insertRecording(env.DB, { ...base, id: 'slack-ok', transcription: 'テスト送信' })

    await notifySlack(env, { ...base, id: 'slack-ok', transcription: 'テスト送信' })

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://hooks.slack.example/services/test')
    expect(calls[0].init.method).toBe('POST')
    const headers = new Headers(calls[0].init.headers as HeadersInit)
    expect(headers.get('content-type')).toBe('application/json')
    const body = JSON.parse(calls[0].init.body as string)
    expect(body.text).toContain('テスト送信')
    expect(body.text).not.toMatch(/https?:\/\//)

    const saved = await getRecording(env.DB, 'slack-ok')
    expect(saved?.notify_error).toBeNull()
  })

  it('Slack が失敗したら notify_error に記録する', async () => {
    vi.stubGlobal('fetch', async () => new Response('server error', { status: 500 }))

    await insertRecording(env.DB, { ...base, id: 'slack-fail' })

    await notifySlack(env, { ...base, id: 'slack-fail' })

    const saved = await getRecording(env.DB, 'slack-fail')
    expect(saved?.notify_error).toContain('500')
  })

  it('fetch が例外を投げても notify_error に記録し、呼び出し元には投げない', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('network down')
    })

    await insertRecording(env.DB, { ...base, id: 'slack-throw' })

    await expect(notifySlack(env, { ...base, id: 'slack-throw' })).resolves.toBeUndefined()

    const saved = await getRecording(env.DB, 'slack-throw')
    expect(saved?.notify_error).toContain('network down')
  })

  it('例外メッセージに Webhook URL が含まれていても notify_error には保存しない', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError(`fetch failed for ${env.SLACK_WEBHOOK_URL}`)
    })

    await insertRecording(env.DB, { ...base, id: 'slack-leak' })

    await notifySlack(env, { ...base, id: 'slack-leak' })

    const saved = await getRecording(env.DB, 'slack-leak')
    expect(saved?.notify_error).not.toContain(env.SLACK_WEBHOOK_URL as string)
    expect(saved?.notify_error).toContain('[redacted]')
  })

  it('SLACK_WEBHOOK_URL が未設定なら何もしない', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    await insertRecording(env.DB, { ...base, id: 'slack-skip' })

    await notifySlack({ ...env, SLACK_WEBHOOK_URL: undefined }, { ...base, id: 'slack-skip' })

    expect(fetchSpy).not.toHaveBeenCalled()

    const saved = await getRecording(env.DB, 'slack-skip')
    expect(saved?.notify_error).toBeNull()
  })
})
