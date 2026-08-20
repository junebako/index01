import { Hono } from 'hono'
import { handleWebhook } from './webhook'
import type { Env } from './types'

const app = new Hono<{ Bindings: Env }>()

app.get('/health', (c) => c.json({ ok: true }))
app.post('/webhook', handleWebhook)

export default app
