import { z } from 'zod'
import { cleanRef } from '../shared/engine/refs.ts'
import { rupees } from '../shared/engine/money.ts'
import type { ConfirmedHow, ConfirmResult, Problem, Registration, RegistrationList, State, TicketPage } from '../shared/types.ts'
import { MAX_UPI_PAISE } from '../shared/upi.ts'
import { newCode, newToken } from './auth.ts'
import type { Config } from './config.ts'
import { many, one, transaction, type Db, type Queryable, type Tx } from './db.ts'
import { linksEmail, problemEmail, ticketEmail } from './emails.ts'
import { closedReason, EVENT_COLUMNS, HOLD_MINUTES, HOLDS_SEAT, ownedEvent, type EventRow } from './events.ts'
import { HttpError, notFound } from './http.ts'
import { enqueue } from './mail.ts'

const line = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters`)
export const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address'))

export function normalizePhone(text: string) {
  const digits = text.replace(/\D/g, '')
  if (/^[6-9]\d{9}$/.test(digits)) return digits
  if (/^(91|0)[6-9]\d{9}$/.test(digits)) return digits.slice(-10)
  return text.trim().startsWith('+') && digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null
}

const phone = z.string().max(30).transform((text, context) => {
  const number = normalizePhone(text)
  if (number) return number
  context.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number' })
  return z.NEVER
})

export const registrationBody = z.object({
  key: z.string().regex(/^[\w-]{8,64}$/),
  ticketId: z.number().int().positive(),
  quantity: z.number().int().min(1).max(10, 'One registration can cover up to 10 people'),
  name: line(80).min(2, 'Enter your name'),
  email,
  phone,
  answers: z.record(z.string().max(12), z.string().trim().max(500, 'An answer is too long')).default({}),
})

export async function register(db: Db, slug: string, body: z.infer<typeof registrationBody>, viewerId: number | null) {
  return transaction(db, async (tx) => {
    const event = await one<EventRow>(tx, `select ${EVENT_COLUMNS} from events e where e.slug = $1 and e.blocked_at is null`, [slug])
    if (!event || (event.status === 'draft' && event.user_id !== viewerId)) throw notFound('This event')
    const before = await one<{ token: string }>(tx, 'select token from registrations where event_id = $1 and client_key = $2', [event.id, body.key])
    if (before) return before.token
    const closed = closedReason(event)
    if (closed === 'draft') throw new HttpError(409, 'Publish the event first. Then people can register.')
    if (closed) throw new HttpError(409, 'Registration is closed.')
    const ticket = await one<{ id: number; name: string; price_paise: number; seats: number | null }>(
      tx,
      'select id, name, price_paise, seats from tickets where id = $1 and event_id = $2 and not archived for update',
      [body.ticketId, event.id],
    )
    if (!ticket) throw new HttpError(409, 'This ticket type is no longer available. Reload the page.')
    if (ticket.seats !== null) {
      const { taken } = (await one<{ taken: number }>(tx, `select coalesce(sum(r.quantity), 0) as taken from registrations r where r.ticket_id = $1 and ${HOLDS_SEAT}`, [ticket.id]))!
      const left = ticket.seats - taken
      if (left <= 0) throw new HttpError(409, `${ticket.name} is sold out.`)
      if (left < body.quantity) throw new HttpError(409, `Only ${left} ${left === 1 ? 'seat is' : 'seats are'} left for ${ticket.name}.`)
    }
    const amount = ticket.price_paise * body.quantity
    if (amount > MAX_UPI_PAISE) throw new HttpError(400, 'UPI allows up to ₹1,00,000 in one payment. Register in smaller groups.')
    const answers: Record<string, string> = {}
    for (const question of event.questions) {
      const answer = body.answers[question.id] ?? ''
      if (!answer && question.required) throw new HttpError(400, `Please answer: ${question.label}`)
      if (answer && question.options.length && !question.options.includes(answer)) throw new HttpError(400, `Choose one of the answers for: ${question.label}`)
      if (answer) answers[question.id] = answer
    }
    const free = amount === 0
    const created = await one<{ id: number; token: string }>(
      tx,
      `insert into registrations (event_id, ticket_id, client_key, code, token, gate_code, name, email, phone, quantity, amount_paise, answers, state, confirmed_at, confirmed_how)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       on conflict (event_id, client_key) do nothing returning id, token`,
      [
        event.id, ticket.id, body.key, `PP${newCode(6)}`, newToken(24), `PAKKA-${newCode(16)}`, body.name, body.email, body.phone, body.quantity, amount,
        JSON.stringify(answers), free ? 'confirmed' : 'unpaid', free ? new Date() : null, free ? 'free' : null,
      ],
    )
    if (!created) return (await one<{ token: string }>(tx, 'select token from registrations where event_id = $1 and client_key = $2', [event.id, body.key]))!.token
    await note(tx, event.id, created.id, free ? 'confirmed' : 'registered', free ? 'free ticket' : rupees(amount))
    return created.token
  })
}

const note = (db: Queryable, eventId: number, registrationId: number | null, kind: string, detail = '') =>
  db.query('insert into activity (event_id, registration_id, kind, detail) values ($1, $2, $3, $4)', [eventId, registrationId, kind, detail])

interface Full {
  id: number
  event_id: number
  ticket_id: number
  code: string
  token: string
  gate_code: string
  name: string
  email: string
  phone: string
  quantity: number
  amount_paise: number
  answers: Record<string, string>
  payer_name: string
  state: State
  problem: Problem | null
  claimed_at: Date | null
  confirmed_at: Date | null
  confirmed_how: ConfirmedHow | null
  confirmed_refs: string[]
  paid_paise: number | null
  paid_on: string | null
  entered: number
  entered_at: Date | null
  created_at: Date
  refs: string[]
}

const REFS = `array(select p.ref from payments p where p.registration_id = r.id order by p.created_at, p.ref) as refs`

export async function ticketPage(db: Queryable, token: string): Promise<TicketPage> {
  const r = await one<Full & EventRow & { registration_state: State; ticket: string; seats: number | null; taken: number; stale: boolean; organiser: string }>(
    db,
    `select ${EVENT_COLUMNS}, r.*, r.state as registration_state, t.name as ticket, t.seats, u.name as organiser, ${REFS},
       r.created_at <= now() - interval '${HOLD_MINUTES} minutes' as stale,
       (select coalesce(sum(r2.quantity), 0) from registrations r2 where r2.ticket_id = t.id and r2.id <> r.id and ${HOLDS_SEAT.replaceAll('r.', 'r2.')}) as taken
     from registrations r join events e on e.id = r.event_id join tickets t on t.id = r.ticket_id join users u on u.id = e.user_id
     where r.token = $1`,
    [token],
  )
  if (!r) throw notFound('This registration')
  if (r.blocked_at) throw new HttpError(410, 'This event page was taken down. Do not pay. If you already paid, contact your bank or call 1930.')
  const state = r.registration_state
  return {
    event: {
      slug: r.slug, title: r.title, venue: r.venue, startsAt: r.starts_at.toISOString(), contact: r.contact, organiser: r.organiser,
      cancelled: state === 'cancelled',
    },
    pay: { upiId: r.upi_id, payeeName: r.payee_name, business: r.upi_is_business },
    name: r.name, email: r.email, code: r.code, ticket: r.ticket, quantity: r.quantity, amountPaise: r.amount_paise, state, problem: r.problem,
    paidPaise: r.paid_paise, refs: r.refs, payerName: r.payer_name, gateCode: state === 'confirmed' ? r.gate_code : null, entered: r.entered,
    soldOut: state === 'unpaid' && r.stale && r.seats !== null && r.taken + r.quantity > r.seats,
  }
}

export const paymentBody = z.object({ ref: z.string().max(200), payerName: line(80).default('') })

const REF_HELP: Record<string, string> = {
  empty: 'Enter the 12-digit number from your UPI app.',
  phonepe: 'That is PhonePe’s own ID. In PhonePe, open the payment and copy the 12-digit number called UTR.',
  google: 'That is Google’s own ID. In Google Pay, open the payment and copy the 12-digit UPI transaction ID.',
  short: 'That number is too short. It has 12 digits.',
  long: 'That number is too long. It has 12 digits.',
  excel: 'Enter all 12 digits of the number.',
  other: 'Enter the 12-digit number from your UPI app. It has only digits.',
}

const MAX_REFS = 5

async function lockByToken(tx: Tx, token: string) {
  const row = await one<{ id: number; event_id: number; state: State; amount_paise: number; phone: string; blocked: boolean }>(
    tx,
    `select r.id, r.event_id, r.state, r.amount_paise, r.phone, e.blocked_at is not null as blocked from registrations r join events e on e.id = r.event_id where r.token = $1 for update of r`,
    [token],
  )
  if (!row) throw notFound('This registration')
  if (row.blocked) throw new HttpError(410, 'This event page was taken down.')
  return row
}

export async function addPayment(db: Db, token: string, body: z.infer<typeof paymentBody>) {
  const { ref, problem } = cleanRef(body.ref)
  if (!ref) throw new HttpError(400, REF_HELP[problem!]!)
  await transaction(db, async (tx) => {
    const row = await lockByToken(tx, token)
    if (row.state === 'confirmed') throw new HttpError(409, 'Your payment is already confirmed.')
    if (row.state === 'cancelled') throw new HttpError(409, 'This registration was cancelled. Contact the organiser.')
    if (ref === `91${row.phone}`) throw new HttpError(400, 'That is your phone number. Enter the 12-digit number of the payment.')
    const { n } = (await one<{ n: number }>(tx, 'select count(*) as n from payments where registration_id = $1 and ref <> $2', [row.id, ref]))!
    if (n >= MAX_REFS) throw new HttpError(409, `You can give up to ${MAX_REFS} payment numbers. Remove a wrong one first.`)
    await tx.query('insert into payments (registration_id, ref) values ($1, $2) on conflict do nothing', [row.id, ref])
    await tx.query(`update registrations set state = 'checking', problem = null, paid_paise = null, claimed_at = now(), payer_name = $2 where id = $1`, [row.id, body.payerName])
    await note(tx, row.event_id, row.id, 'payment-given', ref)
  })
}

export async function removePayment(db: Db, token: string, ref: string) {
  await transaction(db, async (tx) => {
    const row = await lockByToken(tx, token)
    if (row.state === 'confirmed') throw new HttpError(409, 'Your payment is already confirmed.')
    const { rowCount } = await tx.query('delete from payments where registration_id = $1 and ref = $2', [row.id, ref])
    if (!rowCount) return
    await note(tx, row.event_id, row.id, 'payment-removed', ref)
    if (row.state === 'cancelled') return
    const { n } = (await one<{ n: number }>(tx, 'select count(*) as n from payments where registration_id = $1', [row.id]))!
    if (!n && row.state === 'checking') await tx.query(`update registrations set state = 'unpaid', claimed_at = null where id = $1`, [row.id])
  })
}

const iso = (date: Date | null) => date?.toISOString() ?? null

const present = (r: Full): Registration => ({
  id: r.id, code: r.code, token: r.token, name: r.name, email: r.email, phone: r.phone, ticketId: r.ticket_id, quantity: r.quantity, amountPaise: r.amount_paise,
  answers: r.answers, payerName: r.payer_name, state: r.state, problem: r.problem, refs: r.refs, claimedAt: iso(r.claimed_at), confirmedAt: iso(r.confirmed_at),
  confirmedHow: r.confirmed_how, confirmedRefs: r.confirmed_refs, paidPaise: r.paid_paise, paidOn: r.paid_on, entered: r.entered, enteredAt: iso(r.entered_at),
  createdAt: r.created_at.toISOString(),
})

export async function listRegistrations(db: Queryable, userId: number, eventId: number): Promise<RegistrationList> {
  await ownedEvent(db, userId, eventId)
  const rows = await many<Full>(db, `select r.*, ${REFS} from registrations r where r.event_id = $1 order by r.id`, [eventId])
  const used = await many<{ ref: string; paise: number; where: string }>(
    db,
    `select x.ref, r.amount_paise as paise, e.title as where
     from registrations r join events e on e.id = r.event_id
     cross join lateral unnest(case when cardinality(r.confirmed_refs) > 0 then r.confirmed_refs else array(select p.ref from payments p where p.registration_id = r.id) end) as x(ref)
     where e.user_id = $1 and e.id <> $2 and r.confirmed_at is not null and r.state in ('confirmed', 'cancelled') and r.amount_paise > 0`,
    [userId, eventId],
  )
  return { registrations: rows.map(present), usedElsewhere: used }
}

const evidence = z.string().regex(/^(\d{12}|~[\d-]{0,10}~\d{1,12}~[0-9a-f]{1,8})$/)

export const confirmBody = z.object({
  how: z.enum(['statement', 'manual']),
  items: z
    .array(
      z.object({
        id: z.number().int().positive(),
        refs: z.array(evidence).max(20),
        paidPaise: z.number().int().min(0).max(2_000_000_000).nullable(),
        paidOn: z.iso.date().nullable(),
      }),
    )
    .min(1)
    .max(5000),
})

const ticketUrl = (config: Config, token: string) => `${config.baseUrl}/r/${token}`

async function mayMail(db: Queryable, userId: number) {
  return one<{ name: string; email: string }>(db, 'select name, email from users where id = $1 and verified_at is not null', [userId])
}

export async function confirm(db: Db, config: Config, mail: boolean, userId: number, eventId: number, body: z.infer<typeof confirmBody>): Promise<ConfirmResult> {
  return transaction(db, async (tx) => {
    const event = await ownedEvent(tx, userId, eventId, true)
    const byId = new Map(body.items.map((item) => [item.id, item]))
    const rows = await many<Full & { ticket: string }>(
      tx,
      `select r.*, t.name as ticket from registrations r join tickets t on t.id = r.ticket_id
       where r.event_id = $1 and r.id = any($2) and r.state in ('unpaid', 'checking', 'problem') order by r.id for update of r`,
      [eventId, [...byId.keys()]],
    )
    let room = Infinity
    if (config.operator.upiId && !event.pass_at) {
      const { n } = (await one<{ n: number }>(tx, `select count(*) as n from registrations where event_id = $1 and state = 'confirmed' and amount_paise > 0`, [eventId]))!
      room = Math.max(0, config.freePaid - n)
    }
    const chosen = rows.filter((row) => row.amount_paise === 0 || room-- > 0)
    if (chosen.length) {
      await tx.query(
        `update registrations r set state = 'confirmed', problem = null, confirmed_at = now(), confirmed_how = $2,
           confirmed_refs = array(select jsonb_array_elements_text(x.refs)), paid_paise = x.paid_paise, paid_on = x.paid_on
         from jsonb_to_recordset($1::jsonb) as x(id bigint, refs jsonb, paid_paise int, paid_on date) where r.id = x.id`,
        [JSON.stringify(chosen.map(({ id }) => ({ id, refs: byId.get(id)!.refs, paid_paise: byId.get(id)!.paidPaise, paid_on: byId.get(id)!.paidOn }))), body.how],
      )
      await tx.query(
        `insert into activity (event_id, registration_id, kind, detail) select $1, x.id, 'confirmed', x.detail from jsonb_to_recordset($2::jsonb) as x(id bigint, detail text)`,
        [eventId, JSON.stringify(chosen.map(({ id }) => ({ id, detail: body.how === 'statement' ? `statement ${byId.get(id)!.refs.join(', ')}` : 'by hand' })))],
      )
      const owner = mail ? await mayMail(tx, userId) : undefined
      if (owner) {
        for (const row of chosen) {
          await enqueue(
            tx,
            { to: row.email, registrationId: row.id, replyTo: owner.email, fromName: event.title.slice(0, 60) },
            ticketEmail({ event, name: row.name, ticket: row.ticket, quantity: row.quantity, amountPaise: row.amount_paise, code: row.code, gateCode: row.gate_code, url: ticketUrl(config, row.token) }),
          )
        }
      }
    }
    return { confirmed: chosen.map((row) => row.id), waiting: rows.length - chosen.length }
  })
}

export const problemsBody = z.object({
  items: z
    .array(z.object({ id: z.number().int().positive(), problem: z.enum(['missing', 'short', 'reused', 'noref']), paidPaise: z.number().int().min(0).max(2_000_000_000).nullable() }))
    .min(1)
    .max(1000),
})

export async function markProblems(db: Db, config: Config, mail: boolean, userId: number, eventId: number, body: z.infer<typeof problemsBody>) {
  return transaction(db, async (tx) => {
    const event = await ownedEvent(tx, userId, eventId, true)
    const owner = mail ? await mayMail(tx, userId) : undefined
    const changed: number[] = []
    for (const item of body.items) {
      const row = await one<Full>(
        tx,
        `update registrations set state = 'problem', problem = $3, paid_paise = $4
         where id = $1 and event_id = $2 and state in ('unpaid', 'checking', 'problem') and (state <> 'problem' or problem is distinct from $3) returning *`,
        [item.id, eventId, item.problem, item.paidPaise],
      )
      if (!row) continue
      changed.push(row.id)
      await note(tx, eventId, row.id, 'problem', item.problem)
      if (owner) {
        await enqueue(
          tx,
          { to: row.email, registrationId: row.id, replyTo: owner.email, fromName: event.title.slice(0, 60) },
          problemEmail({ title: event.title, name: row.name, contact: event.contact, url: ticketUrl(config, row.token), problem: item.problem, duePaise: row.amount_paise, paidPaise: item.paidPaise }),
        )
      }
    }
    return { changed }
  })
}

export const changeBody = z.object({ action: z.enum(['cancel', 'restore', 'unconfirm']), ids: z.array(z.number().int().positive()).min(1).max(5000) })

const BACK = `case when amount_paise = 0 then 'confirmed' when exists (select 1 from payments p where p.registration_id = registrations.id) then 'checking' else 'unpaid' end`

const CHANGES = {
  cancel: `update registrations set state = 'cancelled', problem = null where event_id = $1 and id = any($2) and state <> 'cancelled' and entered = 0 returning id`,
  restore: `update registrations set state = ${BACK} where event_id = $1 and id = any($2) and state = 'cancelled' returning id`,
  unconfirm: `update registrations set state = ${BACK}, confirmed_at = null, confirmed_how = null, confirmed_refs = '{}', paid_paise = null, paid_on = null
    where event_id = $1 and id = any($2) and state = 'confirmed' and amount_paise > 0 and entered = 0 returning id`,
}

export async function changeRegistrations(db: Db, userId: number, eventId: number, { action, ids }: z.infer<typeof changeBody>) {
  return transaction(db, async (tx) => {
    await ownedEvent(tx, userId, eventId, true)
    const changed = (await many<{ id: number }>(tx, CHANGES[action], [eventId, ids])).map((row) => row.id)
    if (changed.length) await tx.query('insert into activity (event_id, registration_id, kind) select $1, id, $3 from unnest($2::bigint[]) as x(id)', [eventId, changed, action])
    return { changed }
  })
}

export const personBody = z.object({ name: line(80).min(2, 'Enter a name'), email, phone })

export async function changePerson(db: Db, userId: number, id: number, body: z.infer<typeof personBody>) {
  const { rowCount } = await db.query(
    'update registrations r set name = $3, email = $4, phone = $5 from events e where e.id = r.event_id and r.id = $1 and e.user_id = $2',
    [id, userId, body.name, body.email, body.phone],
  )
  if (!rowCount) throw notFound('This registration')
}

export async function history(db: Queryable, userId: number, id: number) {
  const owned = await one(db, 'select 1 from registrations r join events e on e.id = r.event_id where r.id = $1 and e.user_id = $2', [id, userId])
  if (!owned) throw notFound('This registration')
  const rows = await many<{ kind: string; detail: string; created_at: Date }>(db, 'select kind, detail, created_at from activity where registration_id = $1 order by id', [id])
  return rows.map((row) => ({ kind: row.kind, detail: row.detail, at: row.created_at.toISOString() }))
}

export const checkBody = z.object({
  coveredTo: z.iso.date().nullable(),
  paymentsRead: z.number().int().min(0).max(1_000_000),
  summary: z.record(z.string().max(20), z.number().int().min(0)),
})

export async function saveCheck(db: Queryable, userId: number, eventId: number, body: z.infer<typeof checkBody>) {
  await ownedEvent(db, userId, eventId)
  await db.query('insert into checks (event_id, covered_to, payments_read, summary) values ($1, $2, $3, $4)', [eventId, body.coveredTo, body.paymentsRead, JSON.stringify(body.summary)])
}

export async function sendLinks(db: Db, config: Config, slug: string, address: string) {
  const rows = await many<{ token: string; name: string; ticket: string; title: string }>(
    db,
    `select r.token, r.name, t.name as ticket, e.title from registrations r join events e on e.id = r.event_id join tickets t on t.id = r.ticket_id join users u on u.id = e.user_id
     where e.slug = $1 and r.email = $2 and r.state <> 'cancelled' and e.blocked_at is null and u.verified_at is not null order by r.id desc limit 10`,
    [slug, address],
  )
  if (!rows.length) return
  await enqueue(db, { to: address }, linksEmail(rows[0]!.title, rows.map((row) => ({ name: row.name, ticket: row.ticket, url: ticketUrl(config, row.token) }))))
}
