import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { listVisibleTasks, purge } from '../src/db.ts'
import { createTestDb, type SqliteD1 } from './helpers/sqlite-d1.ts'

const NOW = new Date('2026-12-09T12:00:00Z')

function addRepo(db: SqliteD1, id: number, owner = 'Example-Org', name = `Repo${id}`) {
  db.raw
    .prepare(
      `INSERT INTO repos (id, owner, name, owner_lc, name_lc, readme_state, readme_checked_at,
                          added_at, policy_state, policy_checked_at, policy_ok)
       VALUES (?, ?, ?, ?, ?, 'ok', '2026-12-09T11:00:00Z', 'x', 'unstated', '2026-12-09T11:00:00Z', 1)`,
    )
    .run(id, owner, name, owner.toLowerCase(), name.toLowerCase())
}

function addTask(db: SqliteD1, id: number, repoId: number, markedAt = '2026-12-01T00:00:00Z') {
  db.raw
    .prepare(
      `INSERT INTO tasks VALUES (?, ?, ?, 't', '[]', 0, 'x', 'x', 'x', 'm', 'labeled_by_other', ?,
                                 '2026-12-09T11:00:00Z', 5, NULL, NULL, NULL,
                                 NULL, NULL, NULL, NULL, 0, NULL, NULL)`,
    )
    .run(id, repoId, id, markedAt)
}

function setup() {
  const db = createTestDb()
  addRepo(db, 1)
  addTask(db, 7, 1)
  return db
}

const visible = async (db: SqliteD1) => (await listVisibleTasks(db, NOW)).map((t) => t.id)

test('migrations apply and create every table', () => {
  const db = createTestDb()
  const tables = db.raw
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all()
    .map((row) => row.name)
  for (const table of ['repos', 'tasks', 'blocklist', 'collector_state', 'collector_runs']) {
    assert.ok(tables.includes(table), table)
  }
})

test('the fixture blocklist seed applies to the schema, twice', () => {
  const db = createTestDb()
  const seed = readFileSync(new URL('../fixtures/seed-local.sql', import.meta.url), 'utf8')
  db.raw.exec(seed)
  db.raw.exec(seed)
  const rows = db.raw.prepare('SELECT kind, value FROM blocklist').all()
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [{ kind: 'repo', value: 'example-user/blocked' }],
  )
})

test('schema constraints: unknown states and bases are refused, tasks cascade with the repo', () => {
  const db = setup()
  assert.throws(() => db.raw.exec(`UPDATE repos SET readme_state = 'fine'`))
  assert.throws(() => db.raw.exec(`UPDATE tasks SET marker_basis = 'bot'`))
  assert.throws(() => addTask(db, 8, 999))
  db.raw.exec('DELETE FROM repos')
  assert.equal(db.raw.prepare('SELECT count(*) AS n FROM tasks').get()?.n, 0)
})

test('visibility: label_verified_at must be within 6 h (inclusive)', async () => {
  const db = setup()
  db.raw.exec(`UPDATE tasks SET label_verified_at = '2026-12-09T06:00:00Z'`)
  assert.deepEqual(await visible(db), [7])
  db.raw.exec(`UPDATE tasks SET label_verified_at = '2026-12-09T05:59:59Z'`)
  assert.deepEqual(await visible(db), [])
})

/** The same task, listed by the badge only, in a repository whose README has one. */
function badgeSetup() {
  const db = setup()
  db.raw.exec(`UPDATE repos SET badge = 'mint';
    UPDATE tasks SET badge_verified_at = '2026-12-09T11:00:00Z', label_verified_at = NULL,
      marked_at = NULL, marker_basis = NULL, marker_actor = NULL`)
  return db
}

const STATES = ['ok', 'missing', 'unchecked', 'opted_out', 'too_large', 'error']

test('visibility: a labelled task is shown whatever the README state or age', async () => {
  const db = setup()
  for (const state of STATES) {
    db.raw.prepare('UPDATE repos SET readme_state = ?').run(state)
    assert.deepEqual(await visible(db), [7], state)
  }
  db.raw.exec('UPDATE repos SET readme_checked_at = NULL')
  assert.deepEqual(await visible(db), [7])
})

test('visibility: a badge listing needs a README that is ok and has the badge', async () => {
  const db = badgeSetup()
  for (const state of STATES) {
    db.raw.prepare('UPDATE repos SET readme_state = ?').run(state)
    assert.equal((await visible(db)).length, state === 'ok' ? 1 : 0, state)
  }
  db.raw.exec(`UPDATE repos SET readme_state = 'ok', badge = NULL`)
  assert.deepEqual(await visible(db), [])
})

test('visibility: badge listing and README check must be within 24 h (inclusive)', async () => {
  for (const column of ['tasks SET badge_verified_at', 'repos SET readme_checked_at']) {
    const db = badgeSetup()
    db.raw.exec(`UPDATE ${column} = '2026-12-08T12:00:00Z'`)
    assert.deepEqual(await visible(db), [7], column)
    db.raw.exec(`UPDATE ${column} = '2026-12-08T11:59:59Z'`)
    assert.deepEqual(await visible(db), [], column)
  }
})

test('visibility: a stale README takes the mascot from a labelled task', async () => {
  const db = setup()
  db.raw.exec(`UPDATE repos SET badge = 'mint'`)
  assert.equal((await listVisibleTasks(db, NOW))[0]!.badge, 'mint')
  db.raw.exec(`UPDATE repos SET readme_checked_at = '2026-12-08T11:59:59Z'`)
  assert.equal((await listVisibleTasks(db, NOW))[0]!.badge, null)
})

test('a task must be listed by something', () => {
  const db = setup()
  assert.throws(() => db.raw.exec('UPDATE tasks SET label_verified_at = NULL'))
})

test('visibility: blocklist by owner, repository and issue, matched without case', async () => {
  const cases: [string, string, number][] = [
    ['owner', 'example-org', 0],
    ['repo', 'example-org/repo1', 0],
    ['issue', 'example-org/repo1#7', 0],
    ['owner', 'example', 1],
    ['repo', 'example-org/repo', 1],
    ['issue', 'example-org/repo1#70', 1],
    ['repo', 'example-org', 1],
  ]
  for (const [kind, value, count] of cases) {
    const db = setup()
    db.raw.prepare('INSERT INTO blocklist (kind, value) VALUES (?, ?)').run(kind, value)
    assert.equal((await visible(db)).length, count, `${kind} ${value}`)
  }
})

test('visibility: newest label first, then id, at most 200', async () => {
  const db = setup()
  // 20 per repository at most, so spread them.
  for (let id = 8; id < 220; id++) {
    if (id % 20 === 0 || id === 8) addRepo(db, id)
    addTask(db, id, id < 20 ? 8 : id - (id % 20))
  }
  addTask(db, 500, 1, '2026-12-05T00:00:00Z')
  const ids = await visible(db)
  assert.equal(ids.length, 200)
  assert.deepEqual(ids.slice(0, 3), [500, 219, 218])
})

test('the purge keeps repositories with a task, a badge or a recent search result', async () => {
  const db = createTestDb()
  for (let id = 1; id <= 5; id++) addRepo(db, id)
  addTask(db, 7, 1)
  db.raw.exec(`UPDATE repos SET badge = 'text' WHERE id = 2;
    UPDATE repos SET discovered_at = '2026-12-09T00:00:00Z' WHERE id = 3;
    UPDATE repos SET discovered_at = '2026-12-01T00:00:00Z' WHERE id = 4`)
  await purge(db, NOW)
  const ids = db.raw.prepare('SELECT id FROM repos ORDER BY id').all()
  assert.deepEqual(
    ids.map((r) => r.id),
    [1, 2, 3],
  )
})
