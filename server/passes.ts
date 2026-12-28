import { z } from 'zod'
import { cleanRef } from '../shared/engine/refs.ts'
import type { OperatorPurchase, OperatorReport, PassInfo } from '../shared/types.ts'
import type { Config } from './config.ts'
import { many, one, transaction, type Db, type Queryable, type Tx } from './db.ts'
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
    if (!added) {
      const own = await one(tx, `select 1 from purchases where ref = $1 and user_id = $2 and state = 'rejected'`, [ref, userId])
      throw new HttpError(409, own ? `This payment was not found.${config.operator.email ? ` If the number is right, write to ${config.operator.email}.` : ' Check the number.'}` : 'This payment number was used before.')
    }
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
  const { rowCount } = await db.query(
    `insert into reports (event_id, event_title, organiser, organiser_email, reason, contact, upi_ids)
     select e.id, e.title, u.name, u.email, $2, $3, (select string_agg(distinct x.id, ', ') from (select e.upi_id as id union all select one ->> 'upiId' from jsonb_array_elements(e.earlier_upi) one) x)
     from events e join users u on u.id = e.user_id where e.slug = $1 and e.status <> 'draft'`,
    [slug, body.reason, body.contact],
  )
  if (!rowCount) throw notFound('This event')
}

export async function listReports(db: Queryable): Promise<OperatorReport[]> {
  const rows = await many<{
    id: number; event_id: number | null; event_title: string; slug: string | null; organiser: string; organiser_email: string; reason: string; contact: string; upi_ids: string
    created_at: Date; blocked: boolean; account_blocked: boolean
  }>(
    db,
    `select r.*, e.slug, e.blocked_at is not null as blocked, u.blocked_at is not null as account_blocked
     from reports r left join events e on e.id = r.event_id left join users u on u.email = r.organiser_email where r.closed_at is null order by r.id desc limit 500`,
  )
  return rows.map((r) => ({
    id: r.id, eventId: r.event_id, title: r.event_title, slug: r.slug, organiser: r.organiser, email: r.organiser_email, reason: r.reason, contact: r.contact, upiIds: r.upi_ids,
    createdAt: r.created_at.toISOString(), blocked: r.blocked, accountBlocked: r.account_blocked,
  }))
}

export const blockBody = z.object({ blocked: z.boolean() })

const stopMail = (tx: Tx, eventIds: number[]) =>
  tx.query(
    `update emails m set status = 'failed', body_text = '', body_html = '', qr = null from registrations r where r.id = m.registration_id and r.event_id = any($1) and m.status = 'queued'`,
    [eventIds],
  )

export async function blockEvent(db: Db, eventId: number, blocked: boolean) {
  await transaction(db, async (tx) => {
    const { rowCount } = await tx.query('update events set blocked_at = case when $2 then coalesce(blocked_at, now()) end where id = $1', [eventId, blocked])
    if (!rowCount) throw notFound('This event')
    if (blocked) await stopMail(tx, [eventId])
  })
}

export async function blockOrganiser(db: Db, reportId: number, blocked: boolean) {
  await transaction(db, async (tx) => {
    const user = await one<{ id: number }>(tx, 'select u.id from users u join reports r on r.organiser_email = u.email where r.id = $1 for no key update of u', [reportId])
    if (!user) throw new HttpError(404, 'This account does not exist any more.')
    const events = blocked
      ? await many<{ id: number }>(tx, 'update events set blocked_at = now() where user_id = $1 and blocked_at is null returning id', [user.id])
      : await many<{ id: number }>(tx, 'update events e set blocked_at = null from users u where u.id = $1 and e.user_id = u.id and e.blocked_at = u.blocked_at returning e.id', [user.id])
    await tx.query('update users set blocked_at = case when $2 then coalesce(blocked_at, now()) end where id = $1', [user.id, blocked])
    if (blocked) await stopMail(tx, events.map(({ id }) => id))
  })
}

export const closeReport = (db: Queryable, id: number) => db.query('update reports set closed_at = now() where id = $1', [id])
