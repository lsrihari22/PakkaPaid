import request from 'supertest'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { ConfirmResult, OwnEvent, Registration } from '../../shared/types.ts'
import type { Db } from '../../server/db.ts'
import { confirmItem, createTestDb, eventDraft, listOf, liveEvent, newRef, organiser, pageOf, person, registered, setup, type Agent } from './helpers.ts'

let db: Db
let drop: () => Promise<void>
beforeAll(async () => ({ db, drop } = await createTestDb()))
afterAll(() => drop())

const rowOf = async (agent: Agent, event: OwnEvent, token: string): Promise<Registration> => (await listOf(agent, event)).registrations.find((r) => r.token === token)!

async function confirm(agent: Agent, event: OwnEvent, items: ReturnType<typeof confirmItem>[], change: Record<string, unknown> = {}): Promise<ConfirmResult> {
  return (await agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'statement', items, ...change }).expect(200)).body
}

const oneSeat = (seats: number) => ({ tickets: [{ name: 'Entry', pricePaise: 50_000, seats }] })
const raiseSeats = (agent: Agent, event: OwnEvent, seats: number) =>
  agent.put(`/api/my/events/${event.id}`).send(eventDraft({ tickets: event.tickets.map(({ id, name, pricePaise }) => ({ id, name, pricePaise, seats })) })).expect(200)

describe('one payment, one ticket', () => {
  test('a payment used in one event does not confirm somebody in another one, even at the same moment', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const events = [await liveEvent(agent, { title: 'Hackathon' }), await liveEvent(agent, { title: 'Workshop' })]
    const ref = newRef()
    const rows: Registration[] = []
    for (const event of events) rows.push(await rowOf(agent, event, await registered(app, event, {}, ref)))
    const item = (row: Registration) => confirmItem(row.id, { refs: [ref], paidPaise: 50_000, paidOn: '2026-12-12' })
    const results = await Promise.all(events.map((event, i) => confirm(agent, event, [item(rows[i]!)])))
    const winner = results.findIndex((result) => result.confirmed.length === 1)
    const loser = 1 - winner
    expect(results[loser]).toMatchObject({ confirmed: [], taken: [{ id: rows[loser]!.id, where: [events[winner]!.title] }] })
    expect((await rowOf(agent, events[loser]!, rows[loser]!.token)).state).toBe('checking')
    expect(await confirm(agent, events[loser]!, [item(rows[loser]!)], { force: true })).toMatchObject({ confirmed: [rows[loser]!.id], taken: [] })
  })

  test('two tabs cannot confirm two people with the same payment', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const ref = newRef()
    const people = [await registered(app, event, { name: 'Asha' }, ref), await registered(app, event, { name: 'Binod' }, ref)]
    const rows = await Promise.all(people.map((token) => rowOf(agent, event, token)))
    const results = await Promise.all(rows.map((row) => confirm(agent, event, [confirmItem(row.id, { refs: [ref], paidPaise: 50_000 })])))
    expect(results.flatMap((result) => result.confirmed)).toHaveLength(1)
    const [taken] = results.flatMap((result) => result.taken)
    expect([['Asha'], ['Binod']]).toContainEqual(taken!.where)
  })

  test('a payment stays used when the person is cancelled after being confirmed', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const ref = newRef()
    const first = await rowOf(agent, event, await registered(app, event, { name: 'Asha' }, ref))
    const paid = { refs: [ref], paidPaise: 50_000 }
    await confirm(agent, event, [confirmItem(first.id, paid)])
    await agent.post(`/api/my/events/${event.id}/change`).send({ action: 'cancel', ids: [first.id] }).expect(200)
    const second = await rowOf(agent, event, await registered(app, event, {}, ref))
    expect(await confirm(agent, event, [confirmItem(second.id, paid)])).toMatchObject({ confirmed: [], taken: [{ id: second.id, where: ['Asha'] }] })
  })
})

describe('seats', () => {
  test('whoever pays after the seats are gone is told so, and is not confirmed by mistake', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, oneSeat(1))
    const late = await registered(app, event)
    await db.query(`update registrations set created_at = now() - interval '61 minutes' where event_id = $1`, [event.id])
    const quick = await registered(app, event, {}, newRef())
    expect(await pageOf(app, late)).toMatchObject({ state: 'unpaid', soldOut: true, heldUntil: null })
    await request(app).post(`/api/registrations/${late}/payments`).send({ ref: newRef() }).expect(200)
    expect(await pageOf(app, late)).toMatchObject({ state: 'checking', soldOut: true })
    expect(await pageOf(app, quick)).toMatchObject({ state: 'checking', soldOut: false })
    const items = (await listOf(agent, event)).registrations.map((r) => confirmItem(r.id, { refs: r.refs, paidPaise: 50_000 }))
    const lateId = (await rowOf(agent, event, late)).id
    const result = await confirm(agent, event, items)
    expect(result).toMatchObject({ confirmed: [(await rowOf(agent, event, quick)).id], full: [{ id: lateId, ticket: 'Entry' }] })
    await raiseSeats(agent, event, 2)
    expect((await pageOf(app, late)).soldOut).toBe(false)
    expect(await confirm(agent, event, items)).toMatchObject({ confirmed: [lateId], full: [] })
  })

  test('whoever pays late still gets a seat while one is free', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, oneSeat(1))
    const slow = await registered(app, event)
    await db.query(`update registrations set created_at = now() - interval '61 minutes' where event_id = $1`, [event.id])
    await request(app).post(`/api/registrations/${slow}/payments`).send({ ref: newRef() }).expect(200)
    expect((await pageOf(app, slow)).soldOut).toBe(false)
    await request(app).post(`/api/events/${event.slug}/registrations`).send(person(event)).expect(409)
  })

  test('40 people whose hour is over pay at once for the last 3 seats', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, oneSeat(40))
    const tokens = await Promise.all(Array.from({ length: 40 }, () => registered(app, event)))
    await db.query(`update registrations set created_at = now() - interval '61 minutes' where event_id = $1`, [event.id])
    await raiseSeats(agent, event, 3)
    await Promise.all(tokens.map((token) => request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() }).expect(200)))
    const pages = await Promise.all(tokens.map((token) => pageOf(app, token)))
    expect(pages.filter((page) => !page.soldOut)).toHaveLength(3)
  })

  test('whoever did not pay within the hour is told not to, once registration is closed', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const [slow, claimed] = [await registered(app, event), await registered(app, event, {}, newRef())]
    await agent.post(`/api/my/events/${event.id}/status`).send({ status: 'closed' }).expect(200)
    expect((await pageOf(app, slow)).closed).toBe(false)
    await db.query(`update registrations set created_at = now() - interval '61 minutes' where event_id = $1`, [event.id])
    expect(await pageOf(app, slow)).toMatchObject({ state: 'unpaid', soldOut: false, closed: true })
    expect((await pageOf(app, claimed)).closed).toBe(false)
    await request(app).post(`/api/registrations/${slow}/payments`).send({ ref: newRef() }).expect(200)
    expect(await pageOf(app, slow)).toMatchObject({ state: 'checking', closed: false })
  })

  test('the page says how long a seat is kept', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const limited = await pageOf(app, await registered(app, await liveEvent(agent, oneSeat(5))))
    expect(Date.parse(limited.heldUntil!) - Date.now()).toBeGreaterThan(58 * 60_000)
    expect((await pageOf(app, await registered(app, await liveEvent(agent)))).heldUntil).toBeNull()
  })

  test('a person who was asked to correct their number keeps the seat for a day', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, oneSeat(1))
    const row = await rowOf(agent, event, await registered(app, event, {}, newRef()))
    await agent.post(`/api/my/events/${event.id}/problems`).send({ items: [{ id: row.id, problem: 'missing', paidPaise: null }] }).expect(200)
    const join = () => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event))
    await join().expect(409)
    await db.query(`update registrations set problem_at = now() - interval '25 hours' where id = $1`, [row.id])
    await join().expect(201)
    expect(await confirm(agent, event, [confirmItem(row.id)], { how: 'manual' })).toMatchObject({ confirmed: [], full: [{ id: row.id }] })
  })

  test('a cancelled person comes back only while there is a seat', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, oneSeat(1))
    const row = await rowOf(agent, event, await registered(app, event, {}, newRef()))
    const change = (action: string) => agent.post(`/api/my/events/${event.id}/change`).send({ action, ids: [row.id] })
    await change('cancel').expect(200)
    await registered(app, event, {}, newRef())
    expect((await change('restore').expect(409)).body.error).toBe('No seats are left for Entry. Raise the number of seats under Edit first.')
    await raiseSeats(agent, event, 2)
    expect((await change('restore').expect(200)).body.changed).toEqual([row.id])
  })
})

describe('registering again', () => {
  test('the same form sent again corrects an unpaid registration, but not one with a payment', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const body = person(event)
    const send = async (change: Record<string, unknown>) => (await request(app).post(`/api/events/${event.slug}/registrations`).send({ ...body, ...change }).expect(201)).body.token
    const token = await send({})
    expect(await send({ name: 'Corrected Name', quantity: 3 })).toBe(token)
    expect(await pageOf(app, token)).toMatchObject({ name: 'Corrected Name', quantity: 3, amountPaise: 150_000 })
    await request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() }).expect(200)
    expect(await send({ name: 'Too Late', quantity: 1 })).toBe(token)
    expect(await pageOf(app, token)).toMatchObject({ name: 'Corrected Name', quantity: 3, amountPaise: 150_000 })
    expect((await listOf(agent, event)).registrations).toHaveLength(1)
  })

  test('one phone number cannot block all seats without paying', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, oneSeat(50))
    const send = (change: Record<string, unknown> = {}) => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event, { phone: '9812345678', ...change }))
    const answers = await Promise.all(Array.from({ length: 12 }, () => send()))
    expect(answers.filter((a) => a.status === 201)).toHaveLength(5)
    const refused = answers.find((a) => a.status === 409)!
    expect(refused.body.error).toMatch(/already has 5 unpaid registrations/)
    const paid = answers.find((a) => a.status === 201)!.body.token
    await request(app).post(`/api/registrations/${paid}/payments`).send({ ref: newRef() }).expect(200)
    await send().expect(201)
  })
})

describe('many things at once', () => {
  const statuses = (answers: { status: number }[]) => [...new Set(answers.map((a) => a.status))].sort()

  test('saving the event during a rush loses nobody', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const save = (seats: number) => agent.put(`/api/my/events/${event.id}`).send(eventDraft({ tickets: event.tickets.map(({ id, name, pricePaise }) => ({ id, name, pricePaise, seats })) }))
    const joining = Array.from({ length: 60 }, () => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event)))
    const saving = Array.from({ length: 8 }, (_, i) => save(5000 + i))
    expect(statuses(await Promise.all(joining))).toEqual([201])
    expect(statuses(await Promise.all(saving))).toEqual([200])
    expect((await listOf(agent, event)).registrations).toHaveLength(60)
  })

  test('confirming, paying and saving at the same time ends in a clean state', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, oneSeat(30))
    const tokens = await Promise.all(Array.from({ length: 30 }, () => registered(app, event, {}, newRef())))
    const { registrations } = await listOf(agent, event)
    const answers = await Promise.all([
      ...registrations.map((r) => agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'statement', items: [confirmItem(r.id, { refs: r.refs, paidPaise: 50_000 })] })),
      ...tokens.map((token) => request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() })),
      ...Array.from({ length: 5 }, () => raiseSeats(agent, event, 30)),
      ...registrations.slice(0, 10).map((r) => agent.post(`/api/my/events/${event.id}/problems`).send({ items: [{ id: r.id, problem: 'missing', paidPaise: null }] })),
    ])
    expect(statuses(answers).filter((status) => ![200, 409].includes(status))).toEqual([])
    expect((await listOf(agent, event)).registrations.filter((r) => r.state === 'confirmed')).toHaveLength(30)
  })

  test('deleting the event or the account during a rush gives no server error', async () => {
    const { app } = setup(db)
    const quiet = console.error
    const problems: unknown[] = []
    console.error = (...values) => void problems.push(values)
    for (const how of ['event', 'account']) {
      const { agent } = await organiser(app, db)
      const event = await liveEvent(agent)
      const early = await Promise.all(Array.from({ length: 10 }, () => registered(app, event)))
      const rush = Array.from({ length: 40 }, () => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event)))
      const paying = early.map((token) => request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() }))
      const removal = how === 'event' ? agent.delete(`/api/my/events/${event.id}`) : agent.delete('/api/auth/account').send({ password: 'long enough password' })
      const answers = await Promise.all([...rush, ...paying])
      expect((await removal).status).toBe(200)
      expect(statuses(answers).filter((status) => ![200, 201, 404, 409].includes(status))).toEqual([])
      expect((await db.query('select 1 from registrations where event_id = $1', [event.id])).rowCount).toBe(0)
    }
    console.error = quiet
    expect(problems).toEqual([])
  })
})
