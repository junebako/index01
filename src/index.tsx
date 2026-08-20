import { Hono } from 'hono'
import { handleWebhook } from './webhook'
import { dashboardAuth } from './auth'
import { listRecordings, getRecording } from './db'
import { IndexPage, DetailPage } from './views'
import type { Env } from './types'

const PER_PAGE = 50

const app = new Hono<{ Bindings: Env }>()

app.get('/health', (c) => c.json({ ok: true }))
app.post('/webhook', handleWebhook)

app.use('/', dashboardAuth)
app.use('/r/*', dashboardAuth)

app.get('/', async (c) => {
  const page = Math.max(0, Number(c.req.query('page') ?? '0') || 0)
  const recordings = await listRecordings(c.env.DB, PER_PAGE, page * PER_PAGE)
  return c.html(<IndexPage recordings={recordings} page={page} />)
})

app.get('/r/:id', async (c) => {
  const recording = await getRecording(c.env.DB, c.req.param('id'))
  if (!recording) return c.notFound()
  return c.html(<DetailPage recording={recording} />)
})

export default app
