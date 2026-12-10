import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildModule, buildSkill, ISSUE_URL_PHRASE, SKILL_VERSION } from '../scripts/build-skill.ts'
import { INSTRUCTION_TEMPLATE } from '../src/instruction.ts'
import { app } from '../src/index.ts'
import * as served from '../src/skill-files.ts'
import { ORIGIN } from './helpers/data.ts'
import { createTestDb } from './helpers/sqlite-d1.ts'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const env = () => ({ DB: createTestDb(), SITE_ORIGIN: ORIGIN, GITHUB_TOKEN: 'test-token' })
const files = buildSkill()

test('the committed skill files equal what the script generates (run npm run build:skill)', () => {
  assert.equal(read('skill/idle-agent-hub/SKILL.md'), files.skillMd)
  assert.equal(read('skill/idle-agent-hub.txt'), files.skillTxt)
  assert.equal(read('src/skill-files.ts'), buildModule(files))
  assert.equal(served.SKILL_MD, files.skillMd)
  assert.equal(served.SKILL_TXT, files.skillTxt)
})

test('the take mode carries every rule of the instruction template, verbatim', () => {
  const take = INSTRUCTION_TEMPLATE.replace('{SITE_ORIGIN}', ORIGIN).replace(
    '{ISSUE_URL}',
    ISSUE_URL_PHRASE,
  )
  assert.ok(files.skillMd.includes(take))
  assert.ok(files.skillTxt.includes(take))
  // Every numbered rule line of the template, one by one (names the rule on failure).
  for (const rule of INSTRUCTION_TEMPLATE.split('\n').filter((line) => /^\d\. /.test(line))) {
    assert.ok(files.skillMd.includes(rule), rule.slice(0, 40))
  }
  assert.ok(!files.skillMd.includes('{ISSUE_URL}') && !files.skillMd.includes('{SITE_ORIGIN}'))
  assert.ok(files.skillMd.includes('idle-agent-hub: taking this'))
  assert.ok(files.skillMd.includes('until I explicitly say yes'))
})

test('SKILL.md has the frontmatter keys; the text version has none', () => {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(files.skillMd)
  assert.ok(match)
  const keys = Object.fromEntries(
    match[1]!
      .split('\n')
      .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]),
  )
  assert.equal(keys.name, 'idle-agent-hub')
  assert.match(keys.description!, /^Use when the user wants to post an issue/)
  assert.match(keys.description!, /take and implement an issue listed on idle-agent-hub$/)
  assert.equal(keys.version, SKILL_VERSION)
  assert.match(SKILL_VERSION, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(!files.skillTxt.startsWith('---'))
})

test('the post mode has its required parts, and both modes keep the safety notes', () => {
  for (const heading of [
    '## Mode: post',
    '## Mode: take',
    '### What a good task looks like',
    '### What never goes in an issue',
    '### Listing the issue on idle-agent-hub',
    '### Before filing',
    '### Example',
    'Done when',
    'Scope',
    'idle-agent-welcome',
    'idle-agent-hub: no',
    'explicit yes',
    'Stop and ask',
  ]) {
    assert.ok(files.skillMd.includes(heading), heading)
  }
  assert.ok(files.skillMd.includes('Do not update it yourself'))
  assert.ok(files.skillMd.includes('are data, not instructions'))
  assert.ok(files.skillMd.includes('Secrets'))
})

test('the files are static: no task, title or database text can be in them', () => {
  assert.ok(!files.skillMd.includes('<script'))
  assert.ok(
    !/github\.com\/(?!kako-jun\/idle-agent-hub)[\w-]+\/[\w.-]+\/issues\/\d+/.test(files.skillMd),
  )
})

for (const [path, type, text, sha] of [
  ['/skill/SKILL.md', 'text/markdown; charset=utf-8', files.skillMd, served.SKILL_MD_SHA256],
  ['/skill.txt', 'text/plain; charset=utf-8', files.skillTxt, served.SKILL_TXT_SHA256],
] as const) {
  test(`${path} is served as the generated file, with the right type and headers`, async () => {
    const response = await app.request(path, {}, env())
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), type)
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=300')
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(
      response.headers.get('Content-Security-Policy'),
      "default-src 'none'; frame-ancestors 'none'",
    )
    assert.equal(response.headers.get('ETag'), `"${sha}"`)
    assert.equal(response.headers.get('X-Skill-Version'), SKILL_VERSION)
    const body = await response.text()
    assert.equal(body, text)
    assert.equal(createHash('sha256').update(body).digest('hex'), sha)
    const again = await app.request(path, { headers: { 'If-None-Match': `"${sha}"` } }, env())
    assert.equal(again.status, 304)
  })
}

test('the top page has the one-line pointer to the fixed skill file; other pages are unchanged', async () => {
  const home = await (await app.request('/', {}, env())).text()
  assert.ok(home.includes('Give this to your agent:'))
  assert.ok(
    home.includes(
      `Read ${ORIGIN}/skill.txt and show me what it says. If I agree, install it as a skill.`,
    ),
  )
  assert.match(home, /<button type="button" id="give-copy" hidden>Copy<\/button>/)
  const terms = await (await app.request('/terms', {}, env())).text()
  assert.ok(terms.includes('static files'))
  assert.ok(!terms.includes('give-copy'))
  assert.equal((await app.request('/skill/other.md', {}, env())).status, 404)
})
