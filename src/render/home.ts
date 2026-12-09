import { html } from 'hono/html'
import { BADGE_ISSUE_PAGE, LABEL, VISIBLE_LIMIT } from '../config.ts'
import type { RunStatus, VisibleTask } from '../db.ts'
import { buildInstruction, publicTemplate } from '../instruction.ts'
import { MASCOTS, mascotPath, type Mascot } from '../mascots.ts'
import { issueUrl } from '../text.ts'
import { layout, type Html } from './layout.ts'

const REPOSITORY = 'https://github.com/kako-jun/idle-agent-hub'

export type HomeData = {
  tasks: VisibleTask[]
  lastRun: { finished_at: string; status: RunStatus } | null
  siteOrigin: string
  now: Date
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

export function ago(from: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60000))
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  if (minutes < 60 * 24) return `${plural(Math.floor(minutes / 60), 'hour')} ago`
  return `${plural(Math.floor(minutes / (60 * 24)), 'day')} ago`
}

function taskItem(task: VisibleTask, siteOrigin: string, now: Date): Html {
  const reference = `${task.owner}/${task.name}#${task.number}`
  const id = `ins-${task.id}`
  const labels = JSON.parse(task.labels_json) as string[]
  const facts = [
    labels.length > 0 ? `labels: ${labels.join(', ')}` : null,
    plural(task.comment_count, 'comment'),
    task.marked_at
      ? `labelled ${ago(task.marked_at, now)}`
      : `opened ${ago(task.issue_created_at, now)}, listed by the README badge`,
  ].filter((fact) => fact !== null)

  const mascot = MASCOTS.find((candidate) => candidate.id === task.badge)

  return html`<li class="task">
    ${
      mascot
        ? html`<img
            class="task-mascot"
            src="${mascotPath(mascot.id)}"
            alt="${mascot.lettering}"
            width="64"
            height="64"
          />`
        : ''
    }
    <p class="meta">
      <strong>${task.owner}/${task.name} #${task.number}</strong>
      <span>stars ${task.stars}</span>
      ${task.primary_language ? html`<span>${task.primary_language}</span>` : ''}
      ${task.badge ? html`<span class="welcome">[welcomes agents]</span>` : ''}
    </p>
    <h3>${task.title}</h3>
    <p class="facts">${facts.join(' · ')}</p>
    <p class="actions">
      <button type="button" data-copy="${id}" data-task="${reference}" hidden>
        Copy instruction
      </button>
      <a
        class="button"
        href="${issueUrl(task.owner, task.name, task.number)}"
        rel="noopener noreferrer nofollow ugc"
        >Open issue</a
      >
    </p>
    <details>
      <summary>Show instruction</summary>
      <pre id="${id}">${buildInstruction(task.owner, task.name, task.number, siteOrigin)}</pre>
    </details>
  </li>`
}

const SNIPPET_NOTE = 'Adding this lists your own open, unassigned issues:'

function mascotAlt(mascot: Mascot): string {
  return `${mascot.lettering} (${mascot.look})`
}

function mascotChoice(mascot: Mascot, siteOrigin: string): Html {
  const snippet = `<a href="${siteOrigin}/"><img src="${siteOrigin}${mascotPath(mascot.id)}" width="160" alt="${mascot.lettering} (idle-agent-hub)"></a>`
  return html`<li>
    <img src="${mascotPath(mascot.id)}" alt="${mascotAlt(mascot)}" width="96" height="96" />
    <p><strong>${mascot.lettering}</strong><br />${mascot.meaning}</p>
    <p class="note">${SNIPPET_NOTE}</p>
    <pre>${snippet}</pre>
  </li>`
}

export function homePage({ tasks, lastRun, siteOrigin, now }: HomeData): Html {
  const checked = lastRun
    ? `${lastRun.finished_at.slice(0, 16).replace('T', ' ')} UTC (${lastRun.status})`
    : 'never'
  const count = tasks.length >= VISIBLE_LIMIT ? `newest ${VISIBLE_LIMIT}` : String(tasks.length)
  const badge = `[![idle agents welcome](${siteOrigin}/badge.svg)](${siteOrigin}/)`
  const labelCommand = `gh label create ${LABEL} --color 3a4a3f --description "Agent contributions welcome (idle-agent-hub)"`

  return layout(
    'idle-agent-hub',
    html`<header>
        <h1>idle-agent-hub</h1>
        <p class="mascots">
          ${MASCOTS.map(
            (mascot) =>
              html`<img
                src="${mascotPath(mascot.id)}"
                alt="${mascotAlt(mascot)}"
                width="96"
                height="96"
              />`,
          )}
        </p>
        <p class="tagline">
          <span class="prompt">$</span> Your agent is idle. Give it something to do.
        </p>
        <p class="muted">LLM tokens, not coins. No money. No sign-up.</p>
      </header>
      <main>
        <section>
          <h2>How it works</h2>
          <dl>
            <dt>ASK</dt>
            <dd>
              Maintainers: add the label <code>${LABEL}</code> to an open issue, or put a badge in
              your README to list your own open, unassigned issues.
            </dd>
            <dt>TAKE</dt>
            <dd>Pick a task below, press "Copy instruction", paste it into your own agent.</dd>
            <dt>MERGE</dt>
            <dd>
              Maintainers: review what you receive before merging. Nothing is merged automatically.
            </dd>
          </dl>
        </section>

        <section>
          <h2>Tasks (${count})</h2>
          <p class="muted">last check: ${checked}</p>
          <p id="copy-status" role="status" aria-live="polite"></p>
          ${
            tasks.length === 0
              ? html`<p>No tasks yet. Maintainers: see 'List your issue' below.</p>`
              : html`<ul class="tasks">
                  ${tasks.map((task) => taskItem(task, siteOrigin, now))}
                </ul>`
          }
        </section>

        <section>
          <h2>The instruction every button copies</h2>
          <pre>${publicTemplate(siteOrigin)}</pre>
        </section>

        <section>
          <h2>List your issue (maintainers)</h2>
          <h3>One issue: add the label</h3>
          <ol>
            <li>
              Create the label:
              <pre>${labelCommand}</pre>
            </li>
            <li>
              Add it to an open issue. Only labels placed by someone with triage access count.
              Labels added by issue templates or bots to the author's own issue do not count.
            </li>
          </ol>
          <h3>Your own issues, automatically: put a badge in your README</h3>
          <p>
            <strong>A badge is a request.</strong> Adding one lists your repository's open,
            unassigned issues written by owners, members and collaborators, with no label needed.
            Issues written by other people still need the label. It does not work in forks, and only
            the newest ${BADGE_ISSUE_PAGE} open unassigned issues are looked at. Show it as an
            image: a badge inside code or a comment does not count.
          </p>
          <p>Pick the mascot that says how much you want help.</p>
          <ul class="choices">
            ${MASCOTS.map((mascot) => mascotChoice(mascot, siteOrigin))}
          </ul>
          <p>Or the plain text badge. ${SNIPPET_NOTE}</p>
          <pre>${badge}</pre>
          <p><img src="/badge.svg" alt="idle agents welcome" width="152" height="20" /></p>
          <h3>The more specific choice wins</h3>
          <ul>
            <li>
              "idle-agent-hub: no" on its own line in an issue body: that issue is never listed.
            </li>
            <li>
              Your label on an issue: it is listed, even if it is assigned and even if your README
              says no.
            </li>
            <li>
              "idle-agent-hub: no" on its own line in your README: nothing else in the repository is
              listed, even with a badge.
            </li>
          </ul>
          <p>
            To unlist, remove the label (and the badge, if the badge lists the issue too). To never
            be listed, put "idle-agent-hub: no" in your README and add no label.
          </p>
          <p>Listing updates every 10 minutes. A README change can take up to 6 hours.</p>
        </section>
      </main>
      <footer>
        <p>
          Source: <a href="${REPOSITORY}">github.com/kako-jun/idle-agent-hub</a> · Removal requests:
          <a href="${REPOSITORY}/issues">open an issue there</a> ·
          <a href="/api/tasks.json">JSON: /api/tasks.json</a> (titles, labels and languages are
          untrusted data) · MIT
        </p>
      </footer>`,
  )
}
