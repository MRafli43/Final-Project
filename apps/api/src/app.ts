import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { logger as requestLogger } from 'hono/logger'
import { z } from 'zod'
import { chat } from './routes/chat.js'
import { cvRecommend } from './routes/cv-recommend.js'
import { mcp } from './routes/mcp.js'
import { recommend } from './routes/recommend.js'

export const app = new Hono()

app.use(
  '*',
  requestLogger((message) => console.info(message)),
)

app.get('/api/health', (c) => c.json({ status: 'ok' }))
app.route('/api/chat', chat)
app.route('/api/recommend', recommend)
app.route('/api/cv-recommend', cvRecommend)
app.all('/mcp', mcp)

app.get(
  '/api/hello',
  zValidator('query', z.object({ name: z.string().trim().min(1).max(100).default('world') })),
  (c) => {
    const { name } = c.req.valid('query')
    return c.json({ message: `Hello, ${name}!` })
  },
)

app.onError((error, c) => {
  console.error('Unhandled request error', error)
  return c.json({ error: 'Internal server error' }, 500)
})
