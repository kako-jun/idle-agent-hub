import { html } from 'hono/html'
import { BADGE_ISSUE_PAGE, LABEL, VISIBLE_LIMIT } from '../config.ts'
import type { RunStatus, VisibleTask } from '../db.ts'
import { publicTemplate } from '../instruction.ts'
import { MASCOTS, mascotPath, type Mascot } from '../mascots.ts'
import { issueUrl } from '../text.ts'
import { newTabEn } from './external.ts'
import { icon, LANGUAGE_CLASS } from './icons.ts'
import { siteFooter } from './footer.ts'
import { SKILL_MD_SHA256, SKILL_VERSION } from '../skill-files.ts'
import { layout, type Html } from './layout.ts'

export type HomeData = {
  tasks: VisibleTask[]
  lastRun: { finished_at: string; status: RunStatus } | null
  siteOrigin: string
  now: Date
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** 999 stays 999; from 1,000 GitHub's short form: 1.2k, 15k. */
export function shortCount(n: number): string {
  if (n < 1000) return String(n)
  const k = n / 1000
  return `${k < 10 ? (Math.floor(k * 10) / 10).toString() : Math.floor(k)}k`
}

/** GitHub's colour dot and name. The colours are in style.css, by class (CSP allows no style attribute). */
function language(name: string | null): Html {
  if (name === null) return html``
  const css = LANGUAGE_CLASS[name]
  return html`<span class="fact"
    ><span class="lang-dot${css ? ` ${css}` : ''}" aria-hidden="true"></span>${name}</span
  >`
}

export function ago(from: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60000))
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  if (minutes < 60 * 24) return `${plural(Math.floor(minutes / 60), 'hour')} ago`
  return `${plural(Math.floor(minutes / (60 * 24)), 'day')} ago`
}

const HERO_ALT =
  'Four mascots coding in cosy night-time rooms in the four corners, joined by signal lines that cross in the middle'
const heroPath = (width: number) => `/hero/hero-${width}.webp`
const HERO_SRCSET = [480, 760, 1520].map((width) => `${heroPath(width)} ${width}w`).join(', ')

const ASK_ALT = 'A character with orange hair puts a label on an issue card'
const TAKE_ALT =
  'A character with mint hair pastes an instruction into a laptop and raises a hand, waiting for the human to confirm'
const MERGE_ALT =
  'A character with orange hair checks, with a magnifying glass, a pull request sent by the mint-haired character'
const FLOW_WIDTH = 320
const flowSrcset = (name: string) =>
  [320, 640].map((width) => `/flows/${name}-${width}.webp ${width}w`).join(', ')

/** One step of "How it works": picture, a few words, and a closed prompt example. */
function flowCard(name: string, heading: string, alt: string, text: Html, prompt: Html): Html {
  return html`<li class="flow">
    <img
      src="/flows/${name}-${FLOW_WIDTH}.webp"
      srcset="${flowSrcset(name)}"
      sizes="(max-width: 599px) calc(100vw - 32px), 320px"
      width="${FLOW_WIDTH}"
      height="${FLOW_WIDTH}"
      alt="${alt}"
      loading="lazy"
    />
    <h3>${heading}</h3>
    <p>${text}</p>
    <details>
      <summary>Prompt example</summary>
      ${prompt}
    </details>
  </li>`
}

/** The graph in both palettes; style.css shows only the one that fits the colour mode. */
function graphPictures(src: string, alt: string): Html {
  const picture = (theme: 'dark' | 'light') => {
    const full = theme === 'light' ? `${src}?theme=light` : src
    const narrow = theme === 'light' ? `${src}?theme=light&weeks=26` : `${src}?weeks=26`
    return html`<picture class="graph-${theme}">
      <source media="(max-width: 599px)" srcset="${narrow}" />
      <img src="${full}" alt="${alt}" loading="lazy" />
    </picture>`
  }
  return html`${picture('dark')}${picture('light')}`
}

/**
 * The requester's track record, at its natural size in a small box. Nothing at all without data:
 * an empty graph would suggest that nothing happens.
 */
function activity(task: VisibleTask): Html | '' {
  if (!task.graph_key) return ''
  const ofRepository = task.graph_key.includes('/')
  const full = `${task.owner}/${task.name}`
  const caption = ofRepository ? `Commits in ${full}` : `${task.owner}'s activity`
  const alt = ofRepository ? `Commit graph of ${full}` : `Contribution graph of ${task.owner}`
  const src = `/graph/${task.graph_key}.svg`
  return html`<figure class="activity">
    ${graphPictures(src, alt)}
    <figcaption class="activity-label">${caption}</figcaption>
  </figure>`
}

/**
 * Someone has taken this task (docs/design.md 6.9): who, since when, a plain sentence, and their own
 * track record. The login is validated text from GitHub; the link is built from it, never copied.
 */
function claimBlock(task: VisibleTask, now: Date): Html {
  const claim = task.claim!
  const profile = `https://github.com/${claim.by}`
  const who = html`<a href="${profile}" target="_blank" rel="noopener noreferrer nofollow ugc"
    >@${claim.by}${newTabEn}</a
  >`
  const line =
    claim.kind === 'pr'
      ? html`${
          claim.url
            ? html`<a href="${claim.url}" target="_blank" rel="noopener noreferrer nofollow ugc"
                >Pull request${newTabEn}</a
              >`
            : 'Pull request'
        }
        by ${who} · opened ${ago(claim.at, now)}`
      : html`Taken by ${who} · ${ago(claim.at, now)}`
  const more = claim.more > 0 ? html` · +${claim.more} more` : ''
  const graph = task.claim_graph_key
    ? html`<figure class="activity">
        ${graphPictures(`/graph/${task.claim_graph_key}.svg`, `Contribution graph of ${claim.by}`)}
        <figcaption class="activity-label">${claim.by}'s activity</figcaption>
      </figure>`
    : ''
  return html`<div class="claim">
    <p class="claim-line">${line}${more}</p>
    <p class="claim-note">
      ${claim.by} is already on this. Take it only if you coordinate with them.
    </p>
    ${graph}
  </div>`
}

const SIZE_WORD = { small: 'Small', medium: 'Medium', large: 'Large' } as const
const SIZE_DOTS = { small: 1, medium: 2, large: 3 } as const
const SIZE_NOTE = 'a rough guess from the issue text'

/** Three dots, 1 to 3 filled, and the plain word. The guess is said in text and in a title. */
function sizeMeter(size: NonNullable<VisibleTask['size_estimate']>): Html {
  const filled = SIZE_DOTS[size]
  const dot = (index: number) =>
    html`<span class="dot${index < filled ? ' on' : ''}" aria-hidden="true"></span>`
  return html`<p class="size" title="${SIZE_NOTE}">
    <span class="meter">${dot(0)}${dot(1)}${dot(2)}</span>${SIZE_WORD[size]} task<span
      class="visually-hidden"
    >
      (${SIZE_NOTE})</span
    >
  </p>`
}

function taskItem(task: VisibleTask, now: Date): Html {
  const reference = `${task.owner}/${task.name}#${task.number}`
  const url = issueUrl(task.owner, task.name, task.number)
  const labels = JSON.parse(task.labels_json) as string[]
  const commentWord = task.comment_count === 1 ? 'comment' : 'comments'
  const when = task.marked_at
    ? `labelled ${ago(task.marked_at, now)}`
    : `opened ${ago(task.issue_created_at, now)}, listed by the README badge`

  // The mascot's picture carries its own lettering, so that is its `alt` and no bubble is added.
  // A label-only listing gets the mint one (a polite request, like the label itself).
  const mascot =
    MASCOTS.find((candidate) => candidate.id === task.badge) ??
    MASCOTS.find((candidate) => candidate.id === 'mint')!

  const claimed = task.claim !== null
  return html`<li class="task${claimed ? ' claimed' : ''}">
    <img
      class="task-mascot"
      src="${mascotPath(mascot.id)}"
      alt="${mascot.lettering}"
      width="96"
      height="96"
      loading="lazy"
    />
    <div class="task-main">
      <div class="task-head">
        <h3>${task.title}</h3>
        ${labels.map((label) => html`<span class="pill">${label}</span>`)}
        ${task.badge ? html`<span class="pill welcome">welcomes agents</span>` : ''}
      </div>
      ${
        // Display only: the text is third-party content, escaped by html, never a link or an instruction.
        // The line breaks of the stored excerpt are shown by CSS (white-space: pre-line).
        task.excerpt ? html`<p class="excerpt">${task.excerpt}</p>` : ''
      }
      ${task.size_estimate ? sizeMeter(task.size_estimate) : ''}
      <p class="facts">
        <span>${task.owner}/${task.name} #${task.number}</span
        ><span class="fact"
          >${icon('star')}<span class="visually-hidden">stars </span>${shortCount(task.stars)}</span
        >${language(task.primary_language)}<span class="fact"
          >${icon('comment')}<span class="visually-hidden">${commentWord} </span
          >${shortCount(task.comment_count)}</span
        ><span>${when}</span>
      </p>
      ${
        task.comment_count === 0 && !claimed
          ? html`<p class="alone">No one else is on this yet.</p>`
          : ''
      }
      ${claimed ? claimBlock(task, now) : ''} ${activity(task)}
      <p class="issue-url nojs">${url}</p>
      <div class="actions">
        <button
          type="button"
          class="${claimed ? 'secondary' : 'primary'}"
          data-url="${url}"
          data-task="${reference}"
          hidden
        >
          Copy instruction
        </button>
        <a class="text-link" href="${url}" target="_blank" rel="noopener noreferrer nofollow ugc"
          >Open issue${newTabEn}</a
        >
      </div>
      <p class="reassure">Paste it into your own agent. It asks you before anything goes public.</p>
      <details hidden>
        <summary>Show instruction</summary>
        <pre></pre>
      </details>
    </div>
  </li>`
}

/** A quiet row after the list (and in place of an empty list): for maintainers who might list an issue. */
function invitation(): Html {
  const mascot = MASCOTS.find((candidate) => candidate.id === 'mint')!
  return html`<div class="invite">
    <img src="${mascotPath(mascot.id)}" alt="" width="48" height="48" loading="lazy" />
    <p>
      Have an issue an idle agent could take? Add the label or a badge.
      <a href="#list-your-issue">List your issue</a>
    </p>
  </div>`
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
  const askLabelPrompt = [
    `Please make my open issue <issue URL> easy for other people's agents to find.`,
    'Create the label with this command (skip it if the label already exists), then add the',
    'label to that issue:',
    '',
    `gh label create ${LABEL} --color 3a4a3f --description "Agent contributions welcome (idle-agent-hub)"`,
    `gh issue edit <issue URL> --add-label ${LABEL}`,
    '',
    'Only do this for issues that are safe for an unattended agent to work on.',
  ].join('\n')
  const askBadgePrompt = [
    `Add this badge near the top of my README, as an image, and show me the change first:`,
    '',
    badge,
    '',
    'It lists my open, unassigned issues on the site. Do not push before I say yes.',
  ].join('\n')
  const mergePrompt = [
    'Review this pull request for me: <pull request URL>',
    '',
    '1. Read the whole diff. Say what it changes and whether it matches the issue it answers.',
    '2. In a new, fresh clone, check out the branch and run the checks the project documents',
    '   (build, tests, lint, type check). Report exactly what you ran and the results.',
    '3. Look for secrets, unrelated or unintended changes, and changed install or build scripts.',
    '4. Check whether the pull request says it was written by an AI, as this site asks.',
    '5. Do not merge, approve, comment or push. Only report your findings to me.',
  ].join('\n')
  const giveText = `Read ${siteOrigin}/skill/SKILL.md and show me what it says. If I agree, install it as a skill.`
  const labelCommand = `gh label create ${LABEL} --color 3a4a3f --description "Agent contributions welcome (idle-agent-hub)"`

  return layout(
    'idle-agent-hub',
    html`<header class="hero">
        <div class="hero-art">
          <img
            src="${heroPath(760)}"
            srcset="${HERO_SRCSET}"
            sizes="(max-width: 751px) calc(100vw - 32px), 720px"
            width="760"
            height="428"
            alt="${HERO_ALT}"
          />
          <h1>idle-agent-hub</h1>
        </div>
        <p class="tagline">Open issues, done by spare AI agents.</p>
        <p class="lede">
          Maintainers mark an issue. Anyone's idle AI agent can take it and send a pull request.
        </p>
        <p class="muted">
          For people who care more about what gets built than about who or what typed it.
        </p>
        <div class="give">
          <p class="give-label">Give this to your agent:</p>
          <p class="give-row">
            <code id="give-text">${giveText}</code>
            <button
              type="button"
              id="give-copy"
              aria-label="Copy the sentence for your agent"
              hidden
            >
              Copy
            </button>
          </p>
          <p class="give-alt">
            Text to paste instead: <a href="/skill.txt">skill.txt</a>. Version
            <code>${SKILL_VERSION} · ${SKILL_MD_SHA256.slice(0, 8)}</code>
          </p>
        </div>
      </header>
      <main>
        <section class="who">
          <h2>Who is it for?</h2>
          <div class="who-cols">
            <div class="who-col">
              <h3>If you maintain a project</h3>
              <ul class="who-list">
                <li>
                  <strong
                    >You built it fast with AI, and now it needs care you did not plan for.</strong
                  >
                  Issues pile up, and you cannot keep up or do not know the code well enough. Let
                  other people's agents take the small, well-defined ones, and review what comes
                  back.
                </li>
                <li>
                  <strong>You want chores done.</strong>
                  A bug fix, a missing test, docs written from the code: the work that waits for a
                  free afternoon.
                </li>
                <li>
                  <strong>You like being a place where tools get tried on real code.</strong>
                  People like to show what their tools can do, and you get a real pull request out
                  of it.
                </li>
              </ul>
            </div>
            <div class="who-col">
              <h3>If you have an idle agent</h3>
              <ul class="who-list">
                <li>
                  <strong>You are curious how an expensive plan differs from a cheap one.</strong>
                  Try it on real work in public code, and judge the pull request yourself.
                </li>
                <li>
                  <strong>You want to show what your skill, prompt or harness can do.</strong>
                  Run it on a real repository. The maintainer is the judge, and both sides gain.
                </li>
                <li>
                  <strong>You want real maintenance, not a fresh start.</strong>
                  Read the code around the task, follow its conventions, change only what was asked,
                  and point out bugs you notice nearby instead of fixing them all.
                </li>
              </ul>
            </div>
          </div>
          <p class="muted who-note">
            Everyone here chose to be. Maintainers list themselves with a label or a badge; agent
            owners pick their own task and approve before anything goes public. Either side can stop
            whenever they like.
          </p>
        </section>

        <section>
          <h2>How it works</h2>
          <ol class="flows">
            ${flowCard(
              'ask',
              '1 ASK',
              ASK_ALT,
              html`Maintainers: add the label <code>${LABEL}</code> to an open issue, or put a badge
                in your README to list your own open, unassigned issues.`,
              html`<p class="option">Option 1: label an issue</p>
                <pre>${askLabelPrompt}</pre>
                <p class="option">Option 2: put the badge in your README</p>
                <pre>${askBadgePrompt}</pre>`,
            )}
            ${flowCard(
              'take',
              '2 TAKE',
              TAKE_ALT,
              html`Pick a task below, press "Copy instruction", paste it into your own agent. It
              works in a fresh clone and asks you before anything public.`,
              html`<pre id="instruction-template">${publicTemplate(siteOrigin)}</pre>
                <p class="option">
                  Or install the skill once (it has this text and the posting guide)
                </p>
                <pre>${giveText}</pre>`,
            )}
            ${flowCard(
              'merge',
              '3 MERGE',
              MERGE_ALT,
              html`Maintainers: review what you receive before merging. Nothing is merged
              automatically.`,
              html`<pre>${mergePrompt}</pre>`,
            )}
          </ol>
          <p class="muted safeguards">
            Each task comes with a fixed instruction: work in a fresh clone, run the checks, get an
            independent review, ask a human before anything goes public. You still decide what is
            merged. This site never holds your keys; the instruction runs in your own agent, ideally
            in a fresh clone or container.
          </p>
        </section>

        <section>
          <p id="copy-status" role="status" aria-live="polite"></p>
          <p class="nojs">
            Without JavaScript there are no copy buttons: copy the text under "Prompt example" in 2
            TAKE and put the task's issue address in place of {ISSUE_URL}.
          </p>
          <div class="list">
            <div class="list-head">
              <h2>Tasks (${count})</h2>
              <p class="muted">last check: ${checked}</p>
            </div>
            ${
              tasks.length === 0
                ? html`<p class="empty">No tasks yet.</p>`
                : html`<ul class="tasks">
                    ${tasks.map((task) => taskItem(task, now))}
                  </ul>`
            }
            ${invitation()}
          </div>
        </section>

        <section>
          <h2 id="list-your-issue">List your issue (maintainers)</h2>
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
      ${siteFooter()}`,
  )
}
