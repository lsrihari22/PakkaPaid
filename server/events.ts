import { z } from 'zod'
import { addDays } from '../shared/engine/dates.ts'
import { indiaDay } from '../shared/dates.ts'
import type { EventStatus, EventSummary, OwnEvent, OwnTicket, PublicEvent, Question } from '../shared/types.ts'
import { MAX_UPI_PAISE, UPI_ID } from '../shared/upi.ts'
import { newCode, newToken } from './auth.ts'
import { many, one, transaction, type Db, type Queryable, type Tx } from './db.ts'
import { HttpError, notFound } from './http.ts'

export const KEEP_DAYS = 180
export const HOLD_MINUTES = 60
export const HELD_UNTIL = `(greatest(r.created_at, r.number_removed_at) + interval '${HOLD_MINUTES} minutes')`
export const HOLDS_SEAT = `(not r.late and (r.state in ('checking', 'confirmed') or (r.state = 'problem' and r.problem_at > now() - interval '1 day')
  or (r.state = 'unpaid' and ${HELD_UNTIL} > now())))`

export interface EventRow {
  id: number
  user_id: number
  slug: string
  title: string
  description: string
  venue: string
  starts_at: Date
  closes_at: Date | null
  payee_name: string
  upi_id: string
  upi_is_business: boolean
  upi_changed_at: Date | null
  earlier_upi: { upiId: string; until: string }[]
  contact: string
  questions: Question[]
  status: EventStatus
  blocked_at: Date | null
  gate_token: string
  pass_at: Date | null
  poster_tag: string | null
}

export const EVENT_COLUMNS = `e.id, e.user_id, e.slug, e.title, e.description, e.venue, e.starts_at, e.closes_at, e.payee_name, e.upi_id,
  e.upi_is_business, e.upi_changed_at, e.earlier_upi, e.contact, e.questions, e.status, e.blocked_at, e.gate_token, e.pass_at, e.poster_tag`

const line = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters`)
const moment = z.iso.datetime({ offset: true, error: 'Choose a date and time' })

export const eventBody = z
  .object({
    title: line(100).min(3, 'Give the event a name'),
    description: z.string().trim().max(5000, 'Keep the description under 5,000 characters').default(''),
    venue: line(160).default(''),
    startsAt: moment,
    closesAt: moment.nullable().default(null),
    payeeName: line(80).default(''),
    upiId: line(320).default(''),
    upiIsBusiness: z.boolean().default(false),
    contact: line(80).default(''),
    tickets: z
      .array(
        z.object({
          id: z.number().int().positive().optional(),
          name: line(60).min(1, 'Every ticket type needs a name'),
          pricePaise: z.number().int().min(0, 'A price cannot be negative').max(MAX_UPI_PAISE, 'UPI allows up to ₹1,00,000 in one payment'),
          seats: z.number().int().min(1, 'Seats must be 1 or more').max(100_000).nullable(),
        }),
      )
      .min(1, 'Add at least one ticket type')
      .max(12, 'An event can have up to 12 ticket types'),
    questions: z
      .array(
        z.object({
          id: z.string().regex(/^[a-zA-Z0-9]{1,12}$/).optional(),
          label: line(120).min(1, 'Every question needs a text'),
          required: z.boolean(),
          options: z.array(line(60).min(1, 'An answer choice is empty')).max(20),
        }),
      )
      .max(10, 'An event can have up to 10 questions')
      .default([]),
    password: z.string().max(200).optional(),
    key: z.string().regex(/^[\w-]{8,64}$/).optional(),
  })
  .superRefine((body, context) => {
    if (body.tickets.some((ticket) => ticket.pricePaise > 0)) {
      if (!UPI_ID.test(body.upiId)) context.addIssue({ code: 'custom', path: ['upiId'], message: 'Enter the UPI ID that receives the money, like name@okbank' })
      if (!body.payeeName) context.addIssue({ code: 'custom', path: ['payeeName'], message: 'Enter the name people see when they pay' })
    }
    if (body.closesAt && Date.parse(body.closesAt) > Date.parse(body.startsAt) + 7 * 86400_000) {
      context.addIssue({ code: 'custom', path: ['closesAt'], message: 'Registration should close by the event, or shortly after it' })
    }
  })

export type EventBody = z.infer<typeof eventBody>

const slugOf = (title: string) =>
  `${title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'event'}-${newCode(5).toLowerCase()}`

async function saveTickets(tx: Tx, eventId: number, tickets: EventBody['tickets']) {
  await tx.query('select 1 from tickets where event_id = $1 order by id for update', [eventId])
  const existing = new Set((await many<{ id: number }>(tx, 'select id from tickets where event_id = $1', [eventId])).map((t) => t.id))
  const kept: number[] = []
  for (const [position, ticket] of tickets.entries()) {
    if (ticket.id && existing.has(ticket.id)) {
      await tx.query('update tickets set name = $2, price_paise = $3, seats = $4, position = $5, archived = false where id = $1', [
        ticket.id, ticket.name, ticket.pricePaise, ticket.seats, position,
      ])
      kept.push(ticket.id)
    } else {
      const added = await one<{ id: number }>(
        tx,
        'insert into tickets (event_id, name, price_paise, seats, position) values ($1, $2, $3, $4, $5) returning id',
        [eventId, ticket.name, ticket.pricePaise, ticket.seats, position],
      )
      kept.push(added!.id)
    }
  }
  await tx.query('delete from tickets t where event_id = $1 and not (id = any($2)) and not exists (select 1 from registrations r where r.ticket_id = t.id)', [eventId, kept])
  await tx.query('update tickets set archived = true where event_id = $1 and not (id = any($2))', [eventId, kept])
}

const withIds = (questions: EventBody['questions']): Question[] => {
  const used = new Set<string>()
  return questions.map((question) => {
    const id = question.id && !used.has(question.id) ? question.id : newCode(6)
    used.add(id)
    return { id, label: question.label, required: question.required, options: question.options }
  })
}

const values = (body: EventBody) => [
  body.title, body.description, body.venue, body.startsAt, body.closesAt, body.payeeName, body.upiId, body.upiIsBusiness, body.contact,
  JSON.stringify(withIds(body.questions)),
]

export async function createEvent(db: Db, userId: number, body: EventBody) {
  const added = await transaction(db, async (tx) => {
    const event = await one<{ id: number }>(
      tx,
      `insert into events (title, description, venue, starts_at, closes_at, payee_name, upi_id, upi_is_business, contact, questions, user_id, slug, gate_token, client_key)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) on conflict (user_id, client_key) do nothing returning id`,
      [...values(body), userId, slugOf(body.title), newToken(18), body.key ?? null],
    )
    if (event) await saveTickets(tx, event.id, body.tickets)
    return event?.id
  })
  if (added) return added
  const { id } = (await one<{ id: number }>(db, 'select id from events where user_id = $1 and client_key = $2', [userId, body.key]))!
  await updateEvent(db, userId, id, body, async () => false)
  return id
}

export async function ownedEvent(db: Queryable, userId: number, id: number, lock = false) {
  const event = await one<EventRow>(db, `select ${EVENT_COLUMNS} from events e where e.id = $1 and e.user_id = $2${lock ? ' for no key update' : ''}`, [id, userId])
  if (!event) throw notFound('This event')
  return event
}

const TAKEN_DOWN = 'This event page was taken down.'

export async function workingEvent(tx: Tx, userId: number, id: number) {
  await tx.query('select 1 from users where id = $1 for no key update', [userId])
  const event = await ownedEvent(tx, userId, id, true)
  if (event.blocked_at) throw new HttpError(403, TAKEN_DOWN)
  return event
}

export async function seatsLeft(tx: Tx, column: 'id' | 'event_id', value: number) {
  await tx.query(`select 1 from tickets where ${column} = $1 order by id for no key update`, [value])
  const tickets = await many<{ id: number; free: number }>(
    tx,
    `select t.id, t.seats - coalesce(sum(r.quantity) filter (where ${HOLDS_SEAT}), 0) as free from tickets t left join registrations r on r.ticket_id = t.id
     where t.${column} = $1 and t.seats is not null group by t.id`,
    [value],
  )
  const left = new Map(tickets.map((ticket) => [ticket.id, ticket.free]))
  return {
    of: (ticketId: number) => left.get(ticketId) ?? Infinity,
    take({ ticket_id, quantity }: { ticket_id: number; quantity: number }) {
      const free = left.get(ticket_id)
      if (free === undefined) return true
      if (free < quantity) return false
      left.set(ticket_id, free - quantity)
      return true
    },
  }
}

export async function updateEvent(db: Db, userId: number, id: number, body: EventBody, passwordOk: (password: string) => Promise<boolean>) {
  return transaction(db, async (tx) => {
    const event = await ownedEvent(tx, userId, id, true)
    const startsAt = Date.parse(body.startsAt)
    if (startsAt !== event.starts_at.getTime() && startsAt < Date.now() - 86400_000 && (await one(tx, 'select 1 from registrations where event_id = $1 limit 1', [id]))) {
      throw new HttpError(400, 'This date has already passed, and people have registered. Check the day and the year.', { field: 'startsAt' })
    }
    const moved = event.upi_id !== '' && event.upi_id !== body.upiId
    const guarded = moved && event.status !== 'draft'
    if (guarded && !(body.password && (await passwordOk(body.password)))) {
      throw new HttpError(403, body.password ? 'That password is not right.' : 'This event is published, so changing the UPI ID needs your password.', { needPassword: true })
    }
    const used = guarded && (await one(tx, 'select 1 from registrations where event_id = $1 and amount_paise > 0 limit 1', [id])) !== undefined
    await tx.query(
      `update events set title = $1, description = $2, venue = $3, starts_at = $4, closes_at = $5, payee_name = $6, upi_id = $7,
         upi_is_business = $8, contact = $9, questions = $10, upi_changed_at = case when $12 then now() else upi_changed_at end, earlier_upi = $13 where id = $11`,
      [...values(body), id, guarded, JSON.stringify(used ? [...event.earlier_upi, { upiId: event.upi_id, until: indiaDay() }] : event.earlier_upi)],
    )
    await saveTickets(tx, id, body.tickets)
    if (guarded) await tx.query(`insert into activity (event_id, kind, detail) values ($1, 'upi-changed', $2)`, [id, `${event.upi_id} to ${body.upiId}`])
    return { upiChanged: guarded }
  })
}

const posterUrl = (event: { slug: string; poster_tag: string | null }) => (event.poster_tag ? `/api/events/${event.slug}/poster?v=${event.poster_tag}` : null)

const ticketCounts = (db: Queryable, eventId: number) =>
  many<{ id: number; name: string; price_paise: number; seats: number | null; archived: boolean; taken: number; confirmed: number }>(
    db,
    `select t.id, t.name, t.price_paise, t.seats, t.archived,
       coalesce(sum(r.quantity) filter (where ${HOLDS_SEAT}), 0) as taken,
       coalesce(sum(r.quantity) filter (where r.state = 'confirmed'), 0) as confirmed
     from tickets t left join registrations r on r.ticket_id = t.id
     where t.event_id = $1 group by t.id order by t.archived, t.position, t.id`,
    [eventId],
  )

export async function eventForOwner(db: Queryable, userId: number, id: number): Promise<OwnEvent> {
  const event = await ownedEvent(db, userId, id)
  const tickets = await ticketCounts(db, id)
  const paid = await one<{ n: number }>(db, `select count(*) as n from registrations where event_id = $1 and state = 'confirmed' and amount_paise > 0`, [id])
  const check = await one<{ created_at: Date; covered_to: string | null; payments_read: number }>(
    db,
    'select created_at, covered_to, payments_read from checks where event_id = $1 order by id desc limit 1',
    [id],
  )
  const purchase = await one<{ state: string }>(db, `select state from purchases where event_id = $1 and state <> 'rejected' order by state = 'verified' desc limit 1`, [id])
  const refused = purchase || event.pass_at ? undefined : await one<{ ref: string }>(db, `select ref from purchases where event_id = $1 and state = 'rejected' order by id desc limit 1`, [id])
  return {
    id: event.id, slug: event.slug, title: event.title, description: event.description, venue: event.venue,
    startsAt: event.starts_at.toISOString(), closesAt: event.closes_at?.toISOString() ?? null,
    payeeName: event.payee_name, upiId: event.upi_id, upiIsBusiness: event.upi_is_business, upiChangedAt: event.upi_changed_at?.toISOString() ?? null, earlierUpi: event.earlier_upi,
    contact: event.contact, questions: event.questions, status: event.status, closed: closedReason(event), blocked: event.blocked_at !== null, gateToken: event.gate_token,
    poster: posterUrl(event),
    tickets: tickets.map((t): OwnTicket => ({ id: t.id, name: t.name, pricePaise: t.price_paise, seats: t.seats, taken: t.taken, confirmed: t.confirmed, archived: t.archived })),
    pass: event.pass_at ? (purchase?.state === 'claimed' ? 'claimed' : 'verified') : purchase?.state === 'claimed' ? 'waiting' : 'none',
    refusedPass: refused?.ref ?? null,
    paidConfirmed: paid!.n,
    deleteOn: addDays(indiaDay(event.starts_at), KEEP_DAYS),
    lastCheck: check ? { at: check.created_at.toISOString(), coveredTo: check.covered_to, paymentsRead: check.payments_read } : null,
  }
}

export async function listEvents(db: Queryable, userId: number): Promise<EventSummary[]> {
  const rows = await many<{ id: number; slug: string; title: string; starts_at: Date; closes_at: Date | null; status: EventStatus; blocked: boolean; confirmed: number; to_check: number; collected: number }>(
    db,
    `select e.id, e.slug, e.title, e.starts_at, e.closes_at, e.status, e.blocked_at is not null as blocked,
       coalesce(sum(r.quantity) filter (where r.state = 'confirmed'), 0) as confirmed,
       count(r.id) filter (where r.state = 'checking') as to_check,
       coalesce(sum(r.amount_paise) filter (where r.state = 'confirmed'), 0) as collected
     from events e left join registrations r on r.event_id = e.id
     where e.user_id = $1 group by e.id order by e.starts_at desc, e.id desc`,
    [userId],
  )
  return rows.map((e) => ({
    id: e.id, slug: e.slug, title: e.title, startsAt: e.starts_at.toISOString(), closed: closedReason(e), blocked: e.blocked,
    confirmed: e.confirmed, toCheck: e.to_check, collectedPaise: Number(e.collected),
  }))
}

export function closedReason(event: Pick<EventRow, 'status' | 'closes_at' | 'starts_at'>, now = Date.now()): PublicEvent['closed'] {
  if (event.status === 'draft') return 'draft'
  if (event.closes_at ? event.closes_at.getTime() <= now : event.starts_at.getTime() + 86400_000 <= now) return event.starts_at.getTime() + 86400_000 <= now ? 'over' : 'closed'
  return event.status === 'closed' ? 'closed' : null
}

export async function publicEvent(db: Queryable, slug: string, viewerId: number | null): Promise<PublicEvent> {
  const event = await one<EventRow & { organiser: string }>(
    db,
    `select ${EVENT_COLUMNS}, u.name as organiser from events e join users u on u.id = e.user_id where e.slug = $1`,
    [slug],
  )
  if (!event || (event.status === 'draft' && event.user_id !== viewerId)) throw notFound('This event')
  if (event.blocked_at) throw new HttpError(410, TAKEN_DOWN)
  const tickets = await ticketCounts(db, event.id)
  return {
    slug: event.slug, title: event.title, description: event.description, venue: event.venue,
    startsAt: event.starts_at.toISOString(), closesAt: event.closes_at?.toISOString() ?? null,
    organiser: event.organiser, contact: event.contact, poster: posterUrl(event), questions: event.questions,
    tickets: tickets
      .filter((t) => !t.archived)
      .map((t) => ({ id: t.id, name: t.name, pricePaise: t.price_paise, left: t.seats === null ? null : Math.max(0, t.seats - t.taken) })),
    closed: closedReason(event),
    preview: event.status === 'draft',
  }
}

export async function setStatus(db: Queryable, userId: number, id: number, status: 'live' | 'closed') {
  const event = await ownedEvent(db, userId, id)
  if (event.blocked_at) throw new HttpError(403, TAKEN_DOWN)
  const closed = status === 'live' ? closedReason({ ...event, status }) : null
  if (closed) throw new HttpError(409, closed === 'over' ? 'The day of this event has passed. Change the date under Edit first.' : 'The closing time of this event has passed. Choose a later one under Edit first.')
  await db.query('update events set status = $2 where id = $1', [id, status])
}

const PICTURES: [string, (data: Buffer) => boolean][] = [
  ['image/jpeg', (d) => d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff],
  ['image/png', (d) => d.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/webp', (d) => d.subarray(0, 4).toString('latin1') === 'RIFF' && d.subarray(8, 12).toString('latin1') === 'WEBP'],
]

export async function setPoster(db: Queryable, userId: number, id: number, data: Buffer | null) {
  await ownedEvent(db, userId, id)
  if (!data) {
    await db.query('update events set poster = null, poster_type = null, poster_tag = null where id = $1', [id])
    return
  }
  const type = PICTURES.find(([, test]) => test(data))?.[0]
  if (!type) throw new HttpError(400, 'Use a JPG, PNG or WebP picture.')
  await db.query('update events set poster = $2, poster_type = $3, poster_tag = $4 where id = $1', [id, data, type, newCode(8)])
}

export async function poster(db: Queryable, slug: string, viewer: () => Promise<{ id: number } | undefined>) {
  const row = await one<{ user_id: number; poster: Buffer; poster_type: string; draft: boolean }>(
    db,
    `select user_id, poster, poster_type, status = 'draft' as draft from events where slug = $1 and poster is not null and blocked_at is null`,
    [slug],
  )
  if (!row || (row.draft && (await viewer())?.id !== row.user_id)) throw notFound('This picture')
  return row
}

export async function newGateLink(db: Queryable, userId: number, id: number) {
  await ownedEvent(db, userId, id)
  await db.query('update events set gate_token = $2 where id = $1', [id, newToken(18)])
}

export async function removeEvents(tx: Tx, ids: number[]) {
  await tx.query('select 1 from tickets where event_id = any($1) order by id for update', [ids])
  await tx.query('delete from registrations where event_id = any($1)', [ids])
  await tx.query('delete from events where id = any($1)', [ids])
}

export async function deleteEvent(db: Db, userId: number, id: number) {
  await transaction(db, async (tx) => {
    const event = await ownedEvent(tx, userId, id, true)
    if (event.blocked_at) throw new HttpError(403, `${TAKEN_DOWN} It cannot be deleted while people may need its data.`)
    await removeEvents(tx, [id])
  })
}
