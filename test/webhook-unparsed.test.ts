import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import app from '../src/index'
import { getRecording } from '../src/db'

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response('ok', { status: 200 }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /webhook (パース不能)', () => {
  it('multipart でないボディを生のまま保存して 200 を返す', async () => {
    const req = new Request('https://index01.test/webhook', {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token',
        'content-type': 'multipart/form-data; boundary=broken',
      },
      body: 'これは multipart として壊れている',
    })

    const ctx = createExecutionContext()
    const res = await app.fetch(req, env, ctx)
    await waitOnExecutionContext(ctx)

    expect(res.status).toBe(200)

    const { id } = await res.json<{ id: string }>()
    const saved = await getRecording(env.DB, id)
    expect(saved?.status).toBe('unparsed')
    expect(saved?.raw_body_key).toBe(`raw/${id}.bin`)

    const object = await env.BUCKET.get(`raw/${id}.bin`)
    expect(await object!.text()).toBe('これは multipart として壊れている')
  })
})
