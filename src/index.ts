import type { D1Database } from '@cloudflare/workers-types'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { runCollector } from './collector.ts'
import { DEFAULT_SITE_ORIGIN, README_TTL_MINUTES } from './config.ts'
import { lastRun, listVisibleTasks, type Db } from './db.ts'
import { FixtureSource } from './github/fixture.ts'
import { GraphQLSource } from './github/graphql.ts'
import type { GitHubSource, GraphSource } from './github/source.ts'
import { graphSvg, readGraph, runGraphCollector } from './graphs.ts'
import {
  chooseLang,
  langOfPath,
  pagePaths,
  setCookieHeader,
  TWIN_PAGES,
  type Lang,
} from './i18n/lang.ts'
import { buildInstruction, publicTemplate } from './instruction.ts'
import { homePage } from './render/home.ts'
import { notFoundPage } from './render/not-found.ts'
import { termsPage } from './render/terms.ts'
import { securityHeaders } from './security.ts'
import {
  SKILL_MD,
  SKILL_MD_SHA256,
  SKILL_TXT,
  SKILL_TXT_SHA256,
  SKILL_VERSION,
} from './skill-files.ts'
import { iso, isOwner, isRepoName, issueUrl } from './text.ts'

export type Env = {
  DB: Db | D1Database
  SITE_ORIGIN?: string
  COLLECTOR_SOURCE?: string
  FIXTURE_SCENARIO?: string
  README_TTL_MINUTES?: string
  GITHUB_TOKEN?: string
}

const CACHE = 'public, max-age=60'

function siteOrigin(env: Env): string {
  return (env.SITE_ORIGIN || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '')
}

export const app = new Hono<{ Bindings: Env }>()

app.use('*', securityHeaders)

// Languages (docs/design.md, Languages). English pages live at their own address and Japanese ones
// under /ja/. Only the English page routes decide anything from the request: see `languageGate`.
// Everything else (the JSON API, graphs, badges, the skill files) has one language and no twin.
const VARY = 'Accept-Language, Cookie'

const languageGate: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  // Only a page view is decided from the language; anything else falls through to the 404.
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next()
  const english = c.req.path
  const twin = (lang: Lang) => pagePaths(english)[lang]
  const secure = c.req.url.startsWith('https:')
  // The footer link "English" (works without JavaScript): save the choice, then show the page.
  const asked = c.req.query('lang')
  if (asked === 'en' || asked === 'ja') {
    c.header('Set-Cookie', setCookieHeader(asked, secure))
    c.header('Cache-Control', 'no-store')
    c.header('Vary', VARY)
    return c.redirect(twin(asked), 302)
  }
  // The choice made on the site (cookie) beats the browser's language; no header (a crawler) is English.
  if (
    chooseLang(c.req.header('Cookie') ?? null, c.req.header('Accept-Language') ?? null) === 'ja'
  ) {
    c.header('Cache-Control', 'no-store')
    c.header('Vary', VARY)
    return c.redirect(twin('ja'), 302)
  }
  // The English page itself can only be shown when the request did not ask for Japanese, so a shared
  // cache must not give it to someone whose cookie or Accept-Language does.
  c.header('Vary', VARY)
  await next()
}

for (const english of TWIN_PAGES) app.use(english, languageGate)

async function renderHome(env: Env, lang: Lang) {
  const db = env.DB as Db
  const now = new Date()
  return homePage({
    tasks: await listVisibleTasks(db, now),
    lastRun: await lastRun(db),
    siteOrigin: siteOrigin(env),
    now,
    lang,
  })
}

for (const lang of ['en', 'ja'] as const) {
  app.get(pagePaths('/')[lang], async (c) => {
    const page = await renderHome(c.env, lang)
    c.header('Cache-Control', CACHE)
    return c.html(page)
  })
  app.get(pagePaths('/terms')[lang], (c) => {
    c.header('Cache-Control', CACHE)
    return c.html(termsPage(siteOrigin(c.env), lang))
  })
}

// The one-slash variants of the language pages go to the address that is served (`/ja` has no page of its
// own; a trailing slash is not part of a page address).
// The query string goes along (`/terms/?lang=ja` still saves the choice).
const withQuery = (c: Context, to: string) => {
  const at = c.req.url.indexOf('?')
  return c.redirect(at < 0 ? to : to + c.req.url.slice(at), 301)
}
app.get('/ja', (c) => withQuery(c, '/ja/'))
for (const path of ['/terms', '/ja/terms']) app.get(`${path}/`, (c) => withQuery(c, path))

// The skill: two static files generated from the repository (scripts/build-skill.ts). No task,
// title or database content is in them, and the site never rewrites them.
function skillFile(path: string, type: string, text: string, sha256: string) {
  app.get(path, (c) => {
    const etag = `"${sha256}"`
    c.header('Cache-Control', 'public, max-age=300')
    c.header('ETag', etag)
    c.header('X-Skill-Version', SKILL_VERSION)
    c.header('Content-Type', type)
    const sent = (c.req.header('If-None-Match') ?? '')
      .split(',')
      .map((v) => v.trim().replace(/^W\//, ''))
    if (sent.includes(etag) || sent.includes('*')) return c.body(null, 304)
    return c.body(text)
  })
}
skillFile('/skill/SKILL.md', 'text/markdown; charset=utf-8', SKILL_MD, SKILL_MD_SHA256)
skillFile('/skill.txt', 'text/plain; charset=utf-8', SKILL_TXT, SKILL_TXT_SHA256)

app.get('/api/tasks.json', async (c) => {
  const db = c.env.DB as Db
  const now = new Date()
  const origin = siteOrigin(c.env)
  const tasks = await listVisibleTasks(db, now)
  c.header('Cache-Control', CACHE)
  return c.json({
    generated_at: iso(now),
    last_run: await lastRun(db),
    instruction_template: publicTemplate(origin),
    tasks: tasks.map((task) => ({
      repo: `${task.owner}/${task.name}`,
      number: task.number,
      url: issueUrl(task.owner, task.name, task.number),
      title: task.title,
      labels: JSON.parse(task.labels_json) as string[],
      size_estimate: task.size_estimate,
      // The repository's own words about AI contributions, read by a program: `allowed` with a quote and
      // the file's address, `unstated`, or `unchecked`. Never `prohibited`: such a repository is not
      // listed. The quote is untrusted third-party text.
      ai_policy: {
        state: task.policy.state,
        quote: task.policy.quote,
        url: task.policy.url,
      },
      comments: task.comment_count,
      stars: task.stars,
      language: task.primary_language,
      repo_badge: task.badge !== null,
      repo_mascot: task.badge === 'text' ? null : task.badge,
      listed_by: task.listed_by,
      marked_at: task.marked_at,
      created_at: task.issue_created_at,
      // Only a claim that holds now; an expired one is null. The login is untrusted data.
      claim: task.claim
        ? { by: task.claim.by, kind: task.claim.kind, at: task.claim.at, url: task.claim.url }
        : null,
      instruction: buildInstruction(task.owner, task.name, task.number, origin),
    })),
  })
})

// /graph/<owner>.svg or /graph/<owner>/<name>.svg
app.get('/graph/*', async (c) => {
  const match = /^\/graph\/([a-z0-9-]+)(?:\/([a-z0-9._-]+))?\.svg$/.exec(c.req.path)
  const [, owner, name] = match ?? []
  if (!isOwner(owner) || (name !== undefined && !isRepoName(name))) return c.notFound()
  const key = name === undefined ? owner : `${owner}/${name}`
  const levels = await readGraph(c.env.DB as Db, key, new Date())
  if (levels === null) return c.notFound()
  c.header('Content-Type', 'image/svg+xml; charset=utf-8')
  c.header('Cache-Control', 'public, max-age=3600')
  return c.body(
    graphSvg(
      levels,
      c.req.query('weeks') === '26' ? 26 : 53,
      c.req.query('theme') === 'light' ? 'light' : 'dark',
    ),
  )
})

// A page is what a person opens: not the API, not a graph image, not a file other than HTML.
function isPagePath(path: string): boolean {
  return !/^\/(api|graph)\//.test(path) && !/\.(?!html?$)[^/.]*$/i.test(path)
}

app.notFound((c) => {
  c.header('Cache-Control', 'no-store')
  const reads = c.req.method === 'GET' || c.req.method === 'HEAD'
  if (reads && isPagePath(c.req.path)) {
    return c.html(notFoundPage(siteOrigin(c.env), langOfPath(c.req.path)), 404)
  }
  return c.text('Not found', 404)
})

app.onError((error, c) => {
  console.error(error)
  c.header('Cache-Control', 'no-store')
  return c.text('Internal error', 500)
})

function createSource(env: Env): GitHubSource & GraphSource {
  if (env.COLLECTOR_SOURCE === 'fixture') return new FixtureSource(env.FIXTURE_SCENARIO)
  // Without a token the run is recorded as an error and nothing is fetched.
  return new GraphQLSource(env.GITHUB_TOKEN ?? '')
}

export default {
  fetch: app.fetch,
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    const ttl = Number(env.README_TTL_MINUTES || README_TTL_MINUTES)
    const source = createSource(env)
    const now = new Date()
    const summary = await runCollector(env.DB as Db, source, now, {
      siteOrigin: siteOrigin(env),
      readmeTtlMinutes: Number.isFinite(ttl) && ttl >= 0 ? ttl : README_TTL_MINUTES,
    })
    console.log(JSON.stringify(summary))
    // After the tasks are written: whatever happens here cannot remove or hide one.
    console.log(JSON.stringify({ graphs: await runGraphCollector(env.DB as Db, source, now) }))
  },
}
