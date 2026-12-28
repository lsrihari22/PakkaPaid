import { z } from 'zod'
import type { GateEvent, GatePerson, GateScan, State } from '../shared/types.ts'
import { many, one, type Db, type Queryable } from './db.ts'
import { HttpError, notFound } from './http.ts'
import { normalizePhone } from './registrations.ts'

interface Person {
  id: number
  event_id: number
  name: string
  ticket: string
  code: string
  quantity: number
  entered: number
  entered_at: Date | null
  entry_key: string | null
  just_now: boolean
  state: State
}

const PERSON = `r.id, r.event_id, r.name, r.code, r.quantity, r.entered, r.entered_at, r.entry_key, coalesce(r.entered_at > now() - interval '2 minutes', false) as just_now, r.state, (select t.name from tickets t where t.id = r.ticket_id) as ticket`

const present = (p: Person): GatePerson => ({
  id: p.id, name: p.name, ticket: p.ticket, code: p.code, quantity: p.quantity, entered: p.entered, enteredAt: p.entered_at?.toISOString() ?? null, state: p.state,
})

async function gateEvent(db: Queryable, token: string) {
  const event = await one<{ id: number; title: string; starts_at: Date; venue: string }>(
    db,
    'select id, title, starts_at, venue from events where gate_token = $1 and blocked_at is null',
    [token],
  )
  if (!event) throw new HttpError(404, 'This gate link does not work any more. Ask the organiser for the new one.')
  return event
}

export async function gateInfo(db: Queryable, token: string): Promise<GateEvent> {
  const event = await gateEvent(db, token)
  const row = await one<{ entered: number; expected: number }>(
    db,
    `select coalesce(sum(entered), 0) as entered, coalesce(sum(quantity) filter (where state = 'confirmed'), 0) as expected from registrations where event_id = $1`,
    [event.id],
  )
  return { title: event.title, startsAt: event.starts_at.toISOString(), venue: event.venue, entered: row!.entered, expected: row!.expected }
}

const attempt = z.string().regex(/^[\w-]{8,64}$/).nullable().default(null)

export const scanBody = z.object({ code: z.string().trim().max(200), attempt })

export async function scan(db: Db, token: string, { code, attempt }: z.infer<typeof scanBody>): Promise<GateScan> {
  const event = await gateEvent(db, token)
  const admitted = await one<Person>(
    db,
    `update registrations r set entered = 1, entered_at = now(), entry_key = $3
     where r.gate_code = $1 and r.event_id = $2 and r.state = 'confirmed' and r.quantity = 1 and r.entered = 0 returning ${PERSON}`,
    [code, event.id, attempt],
  )
  if (admitted) return { result: 'in', person: present(admitted) }
  const person = await one<Person>(db, `select ${PERSON} from registrations r where r.gate_code = $1`, [code])
  if (!person) return { result: 'unknown', person: null }
  if (person.event_id !== event.id) return { result: 'other-event', person: null }
  if (attempt && person.entry_key === attempt && person.just_now && person.quantity === 1 && person.entered === 1) return { result: 'in', person: present(person) }
  const result = person.state === 'cancelled' ? 'cancelled' : person.state !== 'confirmed' ? 'unpaid' : person.entered >= person.quantity ? 'already' : 'group'
  return { result, person: present(person) }
}

export async function searchGate(db: Queryable, token: string, query: string): Promise<GatePerson[]> {
  const event = await gateEvent(db, token)
  const text = query.trim()
  if (text.length < 2) return []
  const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`
  const phone = /^\d{4}$/.test(text) ? `%${text}` : (normalizePhone(text) ?? '')
  const rows = await many<Person>(
    db,
    `select ${PERSON} from registrations r where r.event_id = $1 and r.state <> 'cancelled'
       and (r.name ilike $2 or r.code = upper($3) or r.phone like $4) order by r.state = 'confirmed' desc, r.name, r.id limit 25`,
    [event.id, like, text, phone],
  )
  return rows.map(present)
}

export const enterBody = z.object({ id: z.number().int().positive(), count: z.number().int().min(1).max(20), attempt })

const NEW_ATTEMPT = '($4::text is null or r.entry_key is distinct from $4)'

export async function enter(db: Db, token: string, { id, count, attempt }: z.infer<typeof enterBody>): Promise<GatePerson> {
  const event = await gateEvent(db, token)
  const row = await one<Person>(
    db,
    `update registrations r set entered = entered + $3, entered_at = now(), entry_key = $4
     where r.id = $1 and r.event_id = $2 and r.state = 'confirmed' and r.entered + $3 <= r.quantity and ${NEW_ATTEMPT} returning ${PERSON}`,
    [id, event.id, count, attempt],
  )
  if (row) return present(row)
  const person = await one<Person>(db, `select ${PERSON} from registrations r where r.id = $1 and r.event_id = $2`, [id, event.id])
  if (!person) throw notFound('This registration')
  if (attempt && person.entry_key === attempt) return present(person)
  if (person.state !== 'confirmed') throw new HttpError(409, 'This payment is not confirmed.')
  throw new HttpError(409, person.entered >= person.quantity ? `${person.name} is already inside.` : `Only ${person.quantity - person.entered} more can enter on this ticket.`)
}

export async function undoEnter(db: Db, token: string, { id, count, attempt }: z.infer<typeof enterBody>): Promise<GatePerson> {
  const event = await gateEvent(db, token)
  const row = await one<Person>(
    db,
    `update registrations r set entered = entered - $3, entered_at = case when entered = $3 then null else entered_at end, entry_key = $4
     where r.id = $1 and r.event_id = $2 and r.entered >= $3 and ${NEW_ATTEMPT} returning ${PERSON}`,
    [id, event.id, count, attempt],
  )
  if (row) return present(row)
  const person = await one<Person>(db, `select ${PERSON} from registrations r where r.id = $1 and r.event_id = $2`, [id, event.id])
  if (person && attempt && person.entry_key === attempt) return present(person)
  throw new HttpError(409, 'There is nothing to undo.')
}
