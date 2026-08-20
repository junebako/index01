import { env } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import { insertRecording, listRecordings, getRecording, setNotifyError } from '../src/db'
import type { Recording } from '../src/types'

const base: Recording = {
  id: 'test-1',
  recorded_at: 1755000000000,
  client: 'ring',
  transcription: 'こんにちは',
  audio_key: 'audio/test-1.m4a',
  audio_size: 1234,
  audio_content_type: 'audio/mp4',
  status: 'ok',
  raw_headers: '{}',
  raw_fields: '{"fields":["recordedAt","client","transcription","audio"]}',
  raw_body_key: null,
  notify_error: null,
  created_at: 1755000001000,
}

describe('db', () => {
  it('保存した録音を id で取り出せる', async () => {
    await insertRecording(env.DB, { ...base, id: 'get-1' })

    const found = await getRecording(env.DB, 'get-1')
    expect(found?.transcription).toBe('こんにちは')
    expect(found?.audio_size).toBe(1234)
  })

  it('存在しない id では null を返す', async () => {
    expect(await getRecording(env.DB, 'missing')).toBeNull()
  })

  it('一覧は created_at の新しい順に返る', async () => {
    await insertRecording(env.DB, { ...base, id: 'list-old', created_at: 1000 })
    await insertRecording(env.DB, { ...base, id: 'list-new', created_at: 2000 })

    const rows = await listRecordings(env.DB, 50, 0)
    const ids = rows.map((r) => r.id)
    expect(ids.indexOf('list-new')).toBeLessThan(ids.indexOf('list-old'))
  })

  it('notify_error を後から書き込める', async () => {
    await insertRecording(env.DB, { ...base, id: 'notify-1' })
    await setNotifyError(env.DB, 'notify-1', 'slack responded 500')

    const found = await getRecording(env.DB, 'notify-1')
    expect(found?.notify_error).toBe('slack responded 500')
  })
})
