import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Db, DbStatement } from '../../src/db.ts'

const MIGRATIONS = new URL('../../migrations/', import.meta.url)

class Statement implements DbStatement {
  private readonly db: DatabaseSync
  private readonly sql: string
  private readonly values: SQLInputValue[]

  constructor(db: DatabaseSync, sql: string, values: SQLInputValue[] = []) {
    this.db = db
    this.sql = sql
    this.values = values
  }

  bind(...values: unknown[]): DbStatement {
    return new Statement(this.db, this.sql, values as SQLInputValue[])
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    const rows = this.db.prepare(this.sql).all(...this.values)
    return { results: rows.map((row) => ({ ...row })) as T[] }
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const { results } = await this.all<T>()
    return results[0] ?? null
  }

  async run(): Promise<{ meta: { changes: number } }> {
    return this.runSync()
  }

  runSync(): { meta: { changes: number } } {
    const result = this.db.prepare(this.sql).run(...this.values)
    return { meta: { changes: Number(result.changes) } }
  }
}

export type SqliteD1 = Db & { raw: DatabaseSync }

/** An in-memory database with every migration applied. `raw` is for assertions and setup. */
export function createTestDb(): SqliteD1 {
  const raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  const files = readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql'))
  for (const file of files.sort()) {
    raw.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'))
  }
  return {
    raw,
    prepare: (sql) => new Statement(raw, sql),
    async batch(statements) {
      raw.exec('BEGIN')
      try {
        const results = statements.map((statement) => (statement as Statement).runSync())
        raw.exec('COMMIT')
        return results
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    },
  }
}

/**
 * Give every repository a fresh "no AI policy stated" read, for tests that are about something else
 * and need their tasks listed (a repository is not listed before its policy has been read).
 */
export function markPoliciesRead(db: SqliteD1, at?: string): void {
  db.raw.exec(
    `UPDATE repos SET policy_state = COALESCE(policy_state, 'unstated'),
       policy_ok = 1, policy_checked_at = ${at ? `'${at}'` : `strftime('%Y-%m-%dT%H:%M:%SZ','now')`}`,
  )
}
