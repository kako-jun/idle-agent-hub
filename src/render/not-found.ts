import { html } from 'hono/html'
import { layout, type Html } from './layout.ts'

export function notFoundPage(): Html {
  return layout(
    'Page not found - idle-agent-hub',
    html`<main>
        <h1>Page not found</h1>
        <p>There is no page at this address.</p>
        <p><a href="/">Back to the task list</a></p>
      </main>
      <footer>
        <p>Not affiliated with GitHub.</p>
      </footer>`,
    { script: false, icons: false },
  )
}
