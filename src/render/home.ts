import { html } from 'hono/html'
import { BADGE_ISSUE_PAGE, LABEL, VISIBLE_LIMIT } from '../config.ts'
import type { RunStatus, VisibleTask } from '../db.ts'
import { publicTemplate } from '../instruction.ts'
import { MASCOTS, mascotPath, type Mascot } from '../mascots.ts'
import { issueUrl } from '../text.ts'
import { dict, type Dict, type Lang } from '../i18n/index.ts'
import { pagePaths } from '../i18n/lang.ts'
import { rich } from '../i18n/rich.ts'
import { keepGroups } from '../i18n/keep-groups.ts'
import { newTab } from './external.ts'
import { icon, LANGUAGE_CLASS } from './icons.ts'
import { siteFooter } from './footer.ts'
import { SKILL_MD_SHA256, SKILL_VERSION } from '../skill-files.ts'
import { layout, type Html } from './layout.ts'

export type HomeData = {
  lang?: Lang
  tasks: VisibleTask[]
  lastRun: { finished_at: string; status: RunStatus } | null
  siteOrigin: string
  now: Date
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

export function ago(from: string, now: Date, lang: Lang = 'en'): string {
  const t = dict(lang).ago
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60000))
  if (minutes < 60) return t.minutes(minutes)
  if (minutes < 60 * 24) return t.hours(Math.floor(minutes / 60))
  return t.days(Math.floor(minutes / (60 * 24)))
}

const heroPath = (width: number) => `/hero/hero-${width}.webp`
const HERO_SRCSET = [480, 760, 1520].map((width) => `${heroPath(width)} ${width}w`).join(', ')

const FLOW_WIDTH = 320
const flowSrcset = (name: string) =>
  [320, 640].map((width) => `/flows/${name}-${width}.webp ${width}w`).join(', ')

/** One step of "How it works": picture, a few words, and a closed prompt example. */
function flowCard(
  t: Dict,
  name: string,
  heading: string,
  alt: string,
  text: Html,
  prompt: Html,
): Html {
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
      <summary>${t.how.promptSummary}</summary>
      ${t.how.promptNote ? html`<p class="english-note">${t.how.promptNote}</p>` : ''} ${prompt}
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
function activity(task: VisibleTask, t: Dict): Html | '' {
  if (!task.graph_key) return ''
  const ofRepository = task.graph_key.includes('/')
  const full = `${task.owner}/${task.name}`
  const caption = ofRepository
    ? t.task.activityOfRepository(full)
    : t.task.activityOfOwner(task.owner)
  const alt = ofRepository ? t.task.altRepository(full) : t.task.altOwner(task.owner)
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
function claimBlock(task: VisibleTask, now: Date, lang: Lang): Html {
  const t = dict(lang)
  const tab = newTab(lang)
  const claim = task.claim!
  const profile = `https://github.com/${claim.by}`
  const who = html`<a href="${profile}" target="_blank" rel="noopener noreferrer nofollow ugc"
    >@${claim.by}${tab}</a
  >`
  const when = ago(claim.at, now, lang)
  const line =
    claim.kind === 'pr'
      ? rich(t.task.claimPr, {
          pr: claim.url
            ? html`<a href="${claim.url}" target="_blank" rel="noopener noreferrer nofollow ugc"
                >${t.task.claimPrLink}${tab}</a
              >`
            : t.task.claimPrLink,
          who,
          ago: when,
        })
      : rich(t.task.claimTaken, { who, ago: when })
  const more = claim.more > 0 ? t.task.claimMore(claim.more) : ''
  const graph = task.claim_graph_key
    ? html`<figure class="activity">
        ${graphPictures(`/graph/${task.claim_graph_key}.svg`, t.task.claimAlt(claim.by))}
        <figcaption class="activity-label">${t.task.claimActivity(claim.by)}</figcaption>
      </figure>`
    : ''
  return html`<div class="claim">
    <p class="claim-line">${line}${more}</p>
    <p class="claim-note">${t.task.claimNote(claim.by)}</p>
    ${graph}
  </div>`
}

const SIZE_DOTS = { small: 1, medium: 2, large: 3 } as const

/** Three dots, 1 to 3 filled, and the plain word. The guess is said in text and in a title. */
function sizeMeter(size: NonNullable<VisibleTask['size_estimate']>, t: Dict): Html {
  const note = t.task.size.note
  const filled = SIZE_DOTS[size]
  const dot = (index: number) =>
    html`<span class="dot${index < filled ? ' on' : ''}" aria-hidden="true"></span>`
  return html`<p class="size" title="${note}">
    <span class="meter">${dot(0)}${dot(1)}${dot(2)}</span>${t.task.size[size]}<span
      class="visually-hidden"
    >
      (${note})</span
    >
  </p>`
}

/**
 * What the repository says about AI contributions (docs/design.md 6.10). Welcome only with a quote
 * from its own files and a link to them; "not stated" and "not checked" are plain and never read as a
 * permission. The quote is third-party text: escaped by html, shown as text, the link built from a known path.
 */
function policyBlock(policy: VisibleTask['policy'], t: Dict, lang: Lang): Html {
  const source = policy.url
    ? html`<a
        class="policy-source"
        href="${policy.url}"
        target="_blank"
        rel="noopener noreferrer nofollow ugc"
        >${t.task.policy.source}${newTab(lang)}</a
      >`
    : ''
  return html`<div class="policy">
    <p class="policy-line">
      <span class="pill${policy.state === 'allowed' ? ' welcome' : ''}"
        >${t.task.policy[policy.state]}</span
      >${source}
    </p>
    ${policy.quote ? html`<p class="policy-quote"><q>${policy.quote}</q></p>` : ''}
  </div>`
}

function taskItem(task: VisibleTask, now: Date, lang: Lang): Html {
  const t = dict(lang)
  const tab = newTab(lang)
  const reference = `${task.owner}/${task.name}#${task.number}`
  const url = issueUrl(task.owner, task.name, task.number)
  const labels = JSON.parse(task.labels_json) as string[]
  const starsSr = t.task.starsSr
  const starCount = shortCount(task.stars)
  const commentsSr = t.task.commentsSr(task.comment_count)
  const when = task.marked_at
    ? t.task.labelled(ago(task.marked_at, now, lang))
    : t.task.listedByBadge(ago(task.issue_created_at, now, lang))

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
        ${task.badge ? html`<span class="pill welcome">${t.task.welcomes}</span>` : ''}
      </div>
      ${
        // Display only: the text is third-party content, escaped by html, never a link or an instruction.
        // The line breaks of the stored excerpt are shown by CSS (white-space: pre-line).
        task.excerpt ? html`<p class="excerpt">${task.excerpt}</p>` : ''
      }
      ${task.size_estimate ? sizeMeter(task.size_estimate, t) : ''}
      ${policyBlock(task.policy, t, lang)}
      <p class="facts">
        <span>${task.owner}/${task.name} #${task.number}</span
        ><span class="fact"
          >${icon('star')}<span class="visually-hidden">${starsSr}</span>${starCount}</span
        >${language(task.primary_language)}<span class="fact"
          >${icon('comment')}<span class="visually-hidden">${commentsSr}</span
          >${shortCount(task.comment_count)}</span
        ><span>${when}</span>
      </p>
      ${task.comment_count === 0 && !claimed ? html`<p class="alone">${t.task.alone}</p>` : ''}
      ${claimed ? claimBlock(task, now, lang) : ''} ${activity(task, t)}
      <p class="issue-url nojs">${url}</p>
      <div class="actions">
        <button
          type="button"
          class="${claimed ? 'secondary' : 'primary'}"
          data-url="${url}"
          data-task="${reference}"
          hidden
        >
          ${t.task.copyInstruction}
        </button>
        <a class="text-link" href="${url}" target="_blank" rel="noopener noreferrer nofollow ugc"
          >${t.task.openIssue}${tab}</a
        >
      </div>
      <p class="reassure">${t.task.reassure}</p>
      <details hidden>
        <summary>${t.task.showInstruction}</summary>
        ${t.task.instructionNote ? html`<p class="english-note">${t.task.instructionNote}</p>` : ''}
        <pre></pre>
      </details>
    </div>
  </li>`
}

/** A quiet row after the list (and in place of an empty list): for maintainers who might list an issue. */
function invitation(t: Dict): Html {
  const mascot = MASCOTS.find((candidate) => candidate.id === 'mint')!
  return html`<div class="invite">
    <img src="${mascotPath(mascot.id)}" alt="" width="48" height="48" loading="lazy" />
    <p>${t.list.invite} <a href="#list-your-issue">${t.list.inviteLink}</a></p>
  </div>`
}

function mascotAlt(mascot: Mascot, t: Dict): string {
  return t.mascots.alt(mascot.lettering, t.mascots[mascot.id].look)
}

function mascotChoice(mascot: Mascot, siteOrigin: string, t: Dict): Html {
  const snippet = `<a href="${siteOrigin}/"><img src="${siteOrigin}${mascotPath(mascot.id)}" width="160" alt="${mascot.lettering} (idle-agent-hub)"></a>`
  return html`<li>
    <img src="${mascotPath(mascot.id)}" alt="${mascotAlt(mascot, t)}" width="96" height="96" />
    <p><strong>${mascot.lettering}</strong><br />${t.mascots[mascot.id].meaning}</p>
    <p class="note">${t.listYours.snippetNote}</p>
    <pre>${snippet}</pre>
  </li>`
}

/** The items of one column of "Who is it for?": a bold lead and the sentence after it. */
function whoItems(items: { lead: string; body: string }[]): Html {
  return html`<ul class="who-list">
    ${items.map((item) => html`<li><strong>${item.lead}</strong> ${item.body}</li>`)}
  </ul>`
}

export function homePage({ tasks, lastRun, siteOrigin, now, lang = 'en' }: HomeData): Html {
  const t = dict(lang)
  const checked = lastRun ? lastRun.finished_at.slice(0, 16).replace('T', ' ') : null
  const capped = tasks.length >= VISIBLE_LIMIT
  const count = capped ? VISIBLE_LIMIT : tasks.length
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
  const english = (text: string) => (text ? html`<p class="english-note">${text}</p>` : '')

  return layout(
    {
      lang,
      title: t.head.homeTitle,
      description: t.head.homeDescription,
      origin: siteOrigin,
      paths: pagePaths('/'),
    },
    html`<header class="hero">
        <div class="hero-art">
          <img
            src="${heroPath(760)}"
            srcset="${HERO_SRCSET}"
            sizes="(max-width: 751px) calc(100vw - 32px), 720px"
            width="760"
            height="428"
            alt="${t.hero.alt}"
          />
          <h1>idle-agent-hub</h1>
        </div>
        <p class="tagline">${t.hero.tagline}</p>
        <p class="lede">${keepGroups(t.hero.lede)}</p>
        <p class="muted">${t.hero.muted}</p>
        <div class="give">
          <p class="give-label">${t.hero.giveLabel}</p>
          <p class="give-row">
            <code id="give-text">${giveText}</code>
            <button type="button" id="give-copy" aria-label="${t.hero.copyLabel}" hidden>
              ${t.hero.copy}
            </button>
          </p>
          <p class="give-alt">
            ${rich(t.hero.giveAlt, {
              link: html`<a href="/skill.txt">skill.txt</a>`,
              version: html`<code>${SKILL_VERSION} · ${SKILL_MD_SHA256.slice(0, 8)}</code>`,
            })}
          </p>
          ${english(t.hero.giveNote)}
        </div>
      </header>
      <main>
        <section class="who">
          <h2>${t.who.heading}</h2>
          <div class="who-cols">
            <div class="who-col">
              <h3>${t.who.maintainers.heading}</h3>
              ${whoItems(t.who.maintainers.items)}
            </div>
            <div class="who-col">
              <h3>${t.who.owners.heading}</h3>
              ${whoItems(t.who.owners.items)}
            </div>
          </div>
          <p class="muted who-note">${t.who.note}</p>
        </section>

        <section>
          <h2>${t.how.heading}</h2>
          <ol class="flows">
            ${flowCard(
              t,
              'ask',
              t.how.ask.heading,
              t.how.ask.alt,
              rich(t.how.ask.text, { label: html`<code>${LABEL}</code>` }),
              html`<p class="option">${t.how.ask.option1}</p>
                <pre>${askLabelPrompt}</pre>
                <p class="option">${t.how.ask.option2}</p>
                <pre>${askBadgePrompt}</pre>`,
            )}
            ${flowCard(
              t,
              'take',
              t.how.take.heading,
              t.how.take.alt,
              rich(t.how.take.text),
              html`<pre id="instruction-template">${publicTemplate(siteOrigin)}</pre>
                <p class="option">${t.how.take.skill}</p>
                <pre>${giveText}</pre>`,
            )}
            ${flowCard(
              t,
              'merge',
              t.how.merge.heading,
              t.how.merge.alt,
              rich(t.how.merge.text),
              html`<pre>${mergePrompt}</pre>`,
            )}
          </ol>
          <p class="muted safeguards">${t.how.safeguards}</p>
        </section>

        <section>
          <p
            id="copy-status"
            role="status"
            aria-live="polite"
            data-copied="${t.copy.copied}"
            data-copy-instruction="${t.copy.copyInstruction}"
            data-copy="${t.copy.copy}"
            data-task-copied="${t.copy.taskCopied}"
            data-give-copied="${t.copy.giveCopied}"
            data-failed="${t.copy.failed}"
          ></p>
          <p class="nojs">${rich(t.list.noJs)}</p>
          <div class="list">
            <div class="list-head">
              <h2>${t.list.heading(count, capped)}</h2>
              <p class="muted">${t.list.lastCheck(checked, lastRun?.status ?? '')}</p>
              ${tasks.length > 0 ? html`<p class="muted list-note">${t.list.policyNote}</p>` : ''}
            </div>
            ${
              tasks.length === 0
                ? html`<p class="empty">${t.list.empty}</p>`
                : html`<ul class="tasks">
                    ${tasks.map((task) => taskItem(task, now, lang))}
                  </ul>`
            }
            ${invitation(t)}
          </div>
        </section>

        <section>
          <h2 id="list-your-issue">${t.listYours.heading}</h2>
          <h3>${t.listYours.oneIssue}</h3>
          <ol>
            <li>
              ${t.listYours.createLabel}
              <pre>${labelCommand}</pre>
            </li>
            <li>${t.listYours.addLabel}</li>
          </ol>
          <h3>${t.listYours.ownIssues}</h3>
          <p>
            <strong>${t.listYours.badgeLead}</strong>
            ${rich(t.listYours.badgeBody, { count: String(BADGE_ISSUE_PAGE) })}
          </p>
          <p>${t.listYours.pickMascot}</p>
          <ul class="choices">
            ${MASCOTS.map((mascot) => mascotChoice(mascot, siteOrigin, t))}
          </ul>
          <p>${rich(t.listYours.plainBadge, { note: t.listYours.snippetNote })}</p>
          <pre>${badge}</pre>
          <p><img src="/badge.svg" alt="idle agents welcome" width="152" height="20" /></p>
          <h3>${t.listYours.moreSpecific}</h3>
          <ul>
            ${t.listYours.rules.map((rule) => html`<li>${rich(rule)}</li>`)}
          </ul>
          <p>${rich(t.listYours.unlist)}</p>
          <p>${t.listYours.timing}</p>
        </section>
      </main>
      ${siteFooter(lang, pagePaths('/'))}`,
  )
}
