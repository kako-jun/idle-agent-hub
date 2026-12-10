import { html } from 'hono/html'
import { siteFooter } from './footer.ts'
import { layout, type Html } from './layout.ts'

export function notFoundPage(): Html {
  return layout(
    'Page not found - idle-agent-hub',
    html`<main>
        <h1>Page not found</h1>
        <p>There is no page at this address.</p>
        <p><a href="/">Back to the task list</a></p>
      </main>
      ${siteFooter()}`,
    { script: false, icons: false },
  )
}
