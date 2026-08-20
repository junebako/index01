import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import app from '../src/index'
import { insertRecording } from '../src/db'
import { PER_PAGE } from '../src/constants'
import type { Recording } from '../src/types'

const CREDS = `Basic ${btoa('admin:test-password')}`

const base: Recording = {
  id: 'page-base',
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
  created_at: 0,
}

let seq = 0
async function insertOne() {
  seq += 1
  await insertRecording(env.DB, { ...base, id: `page-seq-${seq}`, created_at: seq })
}

async function countRecordings(): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) as count FROM recordings').first<{ count: number }>()
  return row?.count ?? 0
}

async function get(path: string) {
  const ctx = createExecutionContext()
  const res = await app.fetch(
    new Request(`https://index01.test${path}`, { headers: { authorization: CREDS } }),
    env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

describe('?page= のクランプ', () => {
  it('page=Infinity はエラーにならず 200 で返る', async () => {
    expect((await get('/?page=Infinity')).status).toBe(200)
  })

  it('page=-5 はエラーにならず 200 で返る (負の値は 0 に丸まる)', async () => {
    expect((await get('/?page=-5')).status).toBe(200)
  })

  it('page=abc はエラーにならず 200 で返る', async () => {
    expect((await get('/?page=abc')).status).toBe(200)
  })

  it('page=1.5 は切り捨てて整数ページとして扱う', async () => {
    const res = await get('/?page=1.5')
    expect(res.status).toBe(200)
    const html = await res.text()
    // floor(1.5) = 1 ページ目として扱われるので「前のページ」(page=0) へのリンクが出る
    expect(html).toContain('/?page=0')
  })
})

describe('次ページリンクの過不足', () => {
  it('総件数がちょうど PER_PAGE の倍数なら次ページリンクを出さず、1 件増えると出る', async () => {
    // このテストの D1 は分離ストレージなので基本的に空だが、念のため既存件数から
    // ちょうど PER_PAGE の倍数になるまで積み増す。
    const before = await countRecordings()
    const remainder = before % PER_PAGE
    const toAdd = remainder === 0 ? PER_PAGE : PER_PAGE - remainder
    for (let i = 0; i < toAdd; i++) await insertOne()

    const total = await countRecordings()
    expect(total % PER_PAGE).toBe(0)

    const full = await get('/')
    expect(await full.text()).not.toContain('次のページ')

    await insertOne()

    const overflow = await get('/')
    expect(await overflow.text()).toContain('次のページ')
  })
})
