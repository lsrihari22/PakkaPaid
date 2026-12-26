import { z } from 'zod'
import { cleanRef } from '../shared/engine/refs.ts'
import type { OperatorPurchase, OperatorReport, PassInfo } from '../shared/types.ts'
import type { Config } from './config.ts'
import { many, one, transaction, type Db, type Queryable } from './db.ts'
import { ownedEvent } from './events.ts'
import { HttpError, notFound } from './http.ts'

export async function passInfo(db: Queryable, config: Config, userId: number, eventId: number): Promise<PassInfo> {
  await ownedEvent(db, userId, eventId)
  if (!config.operator.upiId) throw new HttpError(404, 'Passes are not sold here. Everything is free.')
  return { pricePaise: config.passPaise, upiId: config.operator.upiId, payeeName: config.operator.name, note: `PASS${eventId}` }
}

export const purchaseBody = z.object({ ref: z.string().max(200), payerName: z.string().trim().max(80).default('') })

export async function buyPass(db: Db, config: Config, userId: number, eventId: number, body: z.infer<typeof purchaseBody>) {
  if (!config.operator.upiId) throw new HttpError(404, 'Passes are not sold here. Everything is free.')
  const { ref } = cleanRef(body.ref)
  if (!ref) throw new HttpError(400, 'Enter the 12-digit number from your UPI app.')
  await transaction(db, async (tx) => {
    const event = await ownedEvent(tx, userId, eventId, true)
    if (event.pass_at) throw new HttpError(409, 'This event already has a pass.')
    const rejected = await one<{ n: number }>(tx, `select count(*) as n from purchases where user_id = $1 and state = 'rejected'`, [userId])
    const added = await one(
      tx,
      `insert into purchases (user_id, event_id, event_title, ref, payer_name, amount_paise) values ($1, $2, $3, $4, $5, $6) on conflict (ref) do nothing returning id`,
      [userId, eventId, event.title, ref, body.payerName, config.passPaise],
    )
    if (!added) throw new HttpError(409, 'This payment number was used before.')
    if (rejected!.n === 0) await tx.query('update events set pass_at = now() where id = $1', [eventId])
  })
}

export async function listPurchases(db: Queryable): Promise<OperatorPurchase[]> {
  const rows = await many<{ id: number; name: string | null; email: string | null; event_title: string; ref: string; payer_name: string; amount_paise: number; state: OperatorPurchase['state']; created_at: Date }>(
    db,
    `select p.id, u.name, u.email, p.event_title, p.ref, p.payer_name, p.amount_paise, p.state, p.created_at
     from purchases p left join users u on u.id = p.user_id order by p.state = 'claimed' desc, p.id desc limit 1000`,
  )
  return rows.map((p) => ({
    id: p.id, organiser: p.name ?? 'Deleted account', email: p.email ?? '', eventTitle: p.event_title, ref: p.ref, payerName: p.payer_name, amountPaise: p.amount_paise, state: p.state,
    createdAt: p.created_at.toISOString(),
  }))
}

export const decideBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(1000), state: z.enum(['verified', 'rejected']) })

export async function decidePurchases(db: Db, { ids, state }: z.infer<typeof decideBody>) {
  await transaction(db, async (tx) => {
    const changed = await many<{ event_id: number | null }>(tx, 'update purchases set state = $2 where id = any($1) returning event_id', [ids, state])
    const events = changed.flatMap((row) => (row.event_id ? [row.event_id] : []))
    await tx.query(
      `update events e set pass_at = case when exists (select 1 from purchases p where p.event_id = e.id and p.state = 'verified') then coalesce(e.pass_at, now()) end
       where e.id = any($1) and ($2 = 'verified' or not exists (select 1 from purchases p where p.event_id = e.id and p.state = 'claimed'))`,
      [events, state],
    )
  })
}

export const reportBody = z.object({ reason: z.string().trim().min(5, 'Say in a few words what is wrong').max(1000), contact: z.string().trim().max(120).default('') })

export async function report(db: Queryable, slug: string, body: z.infer<typeof reportBody>) {
  const event = await one<{ id: number }>(db, `select id from events where slug = $1 and status <> 'draft'`, [slug])
  if (!event) throw notFound('This event')
  await db.query('insert into reports (event_id, reason, contact) values ($1, $2, $3)', [event.id, body.reason, body.contact])
}

export async function listReports(db: Queryable): Promise<OperatorReport[]> {
  const rows = await many<{ id: number; event_id: number; title: string; slug: string; name: string; email: string; reason: string; contact: string; created_at: Date; blocked: boolean }>(
    db,
    `select r.id, r.event_id, e.title, e.slug, u.name, u.email, r.reason, r.contact, r.created_at, e.blocked_at is not null as blocked
     from reports r join events e on e.id = r.event_id join users u on u.id = e.user_id where r.closed_at is null order by r.id desc limit 500`,
  )
  return rows.map((r) => ({
    id: r.id, eventId: r.event_id, title: r.title, slug: r.slug, organiser: r.name, email: r.email, reason: r.reason, contact: r.contact,
    createdAt: r.created_at.toISOString(), blocked: r.blocked,
  }))
}

export async function setBlocked(db: Queryable, eventId: number, blocked: boolean) {
  const { rowCount } = await db.query('update events set blocked_at = case when $2 then now() end where id = $1', [eventId, blocked])
  if (!rowCount) throw notFound('This event')
}

export const closeReport = (db: Queryable, id: number) => db.query('update reports set closed_at = now() where id = $1', [id])
