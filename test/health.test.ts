import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import app from '../src/index'

describe('GET /health', () => {
  it('認証なしで ok を返す', async () => {
    const ctx = createExecutionContext()
    const res = await app.fetch(new Request('https://index01.test/health'), env, ctx)
    await waitOnExecutionContext(ctx)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })
})
