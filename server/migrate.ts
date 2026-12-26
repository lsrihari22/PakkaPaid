import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { many, transaction, type Db } from './db.ts'

const directory = path.resolve(import.meta.dirname, '../migrations')

export async function ensureDatabase(connectionString: string) {
  const url = new URL(connectionString)
  const name = decodeURIComponent(url.pathname.slice(1))
  url.pathname = '/postgres'
  const client = new pg.Client({ connectionString: url.toString() })
  await client.connect()
  try {
    const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [name])
    if (!rowCount) await client.query(`create database ${client.escapeIdentifier(name)}`)
  } finally {
    await client.end()
  }
}

export async function migrate(db: Db): Promise<string[]> {
  const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort()
  return transaction(db, async (tx) => {
    await tx.query('select pg_advisory_xact_lock(724417)')
    await tx.query('create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())')
    const done = new Set((await many<{ name: string }>(tx, 'select name from migrations')).map((row) => row.name))
    const pending = files.filter((file) => !done.has(file))
    for (const file of pending) {
      await tx.query(await readFile(path.join(directory, file), 'utf8'))
      await tx.query('insert into migrations (name) values ($1)', [file])
    }
    return pending
  })
}
