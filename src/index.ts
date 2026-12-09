import { Hono } from 'hono'

export const app = new Hono()

app.get('/', (c) => c.text('idle-agent-hub'))

export default {
  fetch: app.fetch,
  async scheduled(): Promise<void> {},
}
