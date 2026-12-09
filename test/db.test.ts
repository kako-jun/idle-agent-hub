import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deleteOrphanRepos, listVisibleTasks, purge } from '../src/db.ts'
import { createTestDb, type SqliteD1 } from './helpers/sqlite-d1.ts'

const NOW = new Date('2026-12-09T12:00:00Z')

function addRepo(db: SqliteD1, id: number, owner = 'Example-Org', name = `Repo${id}`) {
  db.raw
    .prepare(
      `INSERT INTO repos (id, owner, name, owner_lc, name_lc, readme_state, readme_checked_at,
                          last_seen_sweep) VALUES (?, ?, ?, ?, ?, 'ok', '2026-12-09T11:00:00Z', 5)`,
    )
    .run(id, owner, name, owner.toLowerCase(), name.toLowerCase())
}

function addTask(db: SqliteD1, id: number, repoId: number, markedAt = '2026-12-01T00:00:00Z') {
  db.raw
    .prepare(
      `INSERT INTO tasks VALUES (?, ?, ?, 't', '[]', 0, 'x', 'x', 'm', 'labeled_by_other', ?, 'x',
                                 '2026-12-09T11:00:00Z', 5)`,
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

test('visibility: verified_at must be within 6 h (inclusive)', async () => {
  const db = setup()
  db.raw.exec(`UPDATE tasks SET verified_at = '2026-12-09T06:00:00Z'`)
  assert.deepEqual(await visible(db), [7])
  db.raw.exec(`UPDATE tasks SET verified_at = '2026-12-09T05:59:59Z'`)
  assert.deepEqual(await visible(db), [])
})

test('visibility: only ok and missing README states are shown', async () => {
  const db = setup()
  const expected = { ok: 1, missing: 1, unchecked: 0, opted_out: 0, too_large: 0, error: 0 }
  for (const [state, count] of Object.entries(expected)) {
    db.raw.prepare('UPDATE repos SET readme_state = ?').run(state)
    assert.equal((await visible(db)).length, count, state)
  }
})

test('visibility: the README check must be within 24 h (inclusive) and present', async () => {
  const db = setup()
  db.raw.exec(`UPDATE repos SET readme_checked_at = '2026-12-08T12:00:00Z'`)
  assert.deepEqual(await visible(db), [7])
  db.raw.exec(`UPDATE repos SET readme_checked_at = '2026-12-08T11:59:59Z'`)
  assert.deepEqual(await visible(db), [])
  db.raw.exec(`UPDATE repos SET readme_checked_at = NULL`)
  assert.deepEqual(await visible(db), [])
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
  for (let id = 8; id < 220; id++) addTask(db, id, 1)
  addTask(db, 500, 1, '2026-12-05T00:00:00Z')
  const ids = await visible(db)
  assert.equal(ids.length, 200)
  assert.deepEqual(ids.slice(0, 3), [500, 219, 218])
})

test('an opted-out repository row survives while the search returns it', async () => {
  const db = createTestDb()
  addRepo(db, 1)
  addRepo(db, 2)
  db.raw.exec(`UPDATE repos SET readme_state = 'opted_out' WHERE id = 1`)
  const ids = () =>
    db.raw
      .prepare('SELECT id FROM repos ORDER BY id')
      .all()
      .map((r) => r.id)

  // Last returned in sweep 5: kept in sweeps 5 and 6, dropped in 7. Other orphans go at once.
  await deleteOrphanRepos(db, 5)
  assert.deepEqual(ids(), [1])
  await purge(db, NOW, 6)
  assert.deepEqual(ids(), [1])
  await deleteOrphanRepos(db, 7)
  assert.deepEqual(ids(), [])
})
