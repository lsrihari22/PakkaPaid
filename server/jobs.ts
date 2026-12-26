import type { Db } from './db.ts'
import { KEEP_DAYS } from './events.ts'

export async function cleanUp(db: Db) {
  await db.query('delete from sessions where expires_at < now()')
  await db.query('delete from account_tokens where expires_at < now()')
  await db.query(`delete from emails where status <> 'queued' and created_at < now() - interval '30 days'`)
  await db.query('delete from reports where closed_at < now() - make_interval(days => $1)', [KEEP_DAYS])
  const { rowCount } = await db.query(
    `delete from registrations r using events e where e.id = r.event_id and e.starts_at < now() - make_interval(days => $1)`,
    [KEEP_DAYS],
  )
  if (rowCount) console.log(`Deleted ${rowCount} registrations of events older than ${KEEP_DAYS} days`)
}
