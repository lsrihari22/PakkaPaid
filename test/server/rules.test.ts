import request from 'supertest'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { OwnEvent } from '../../shared/types.ts'
import { one, type Db } from '../../server/db.ts'
import { problemEmail, ticketEmail } from '../../server/emails.ts'
import { cleanUp } from '../../server/jobs.ts'
import { confirmItem, createTestDb, eventDraft, listOf, liveEvent, newRef, organiser, pageOf, person, registered, setup, soon, type Agent } from './helpers.ts'

let db: Db
let drop: () => Promise<void>
beforeAll(async () => {
  ({ db, drop } = await createTestDb())
})
afterAll(() => drop())

const seats = (n: number) => ({ tickets: [{ name: 'Entry', pricePaise: 50_000, seats: n }] })
const rowOf = async (agent: Agent, event: OwnEvent, token: string) => (await listOf(agent, event)).registrations.find((r) => r.token === token)!
const change = (agent: Agent, event: OwnEvent, action: string, ids: number[]) => agent.post(`/api/my/events/${event.id}/change`).send({ action, ids })
const ask = (agent: Agent, event: OwnEvent, id: number, problem = 'missing') => agent.post(`/api/my/events/${event.id}/problems`).send({ items: [{ id, problem, paidPaise: null }] }).expect(200)
const confirm = async (agent: Agent, event: OwnEvent, items: object[], how = 'manual') => (await agent.post(`/api/my/events/${event.id}/confirm`).send({ how, items }).expect(200)).body
const age = (column: string, hours: number, id: number) => db.query(`update registrations set ${column} = now() - make_interval(hours => $1) where id = $2`, [hours, id])

describe('one seat is never given twice', () => {
  const both = async (agent: Agent, event: OwnEvent) => confirm(agent, event, (await listOf(agent, event)).registrations.map((r) => confirmItem(r.id)))

  test('asking somebody again after their day is over does not bring the seat back', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, seats(1))
    const slow = await registered(app, event, {}, newRef())
    const { id } = await rowOf(agent, event, slow)
    await ask(agent, event, id)
    await age('problem_at', 25, id)
    await registered(app, event, {}, newRef())
    await ask(agent, event, id, 'short')
    expect(await pageOf(app, slow)).toMatchObject({ state: 'problem', soldOut: true, heldUntil: null })
    expect(await both(agent, event)).toMatchObject({ full: [{ id }] })
  })

  test('asking somebody who never typed a number after the hour does not bring the seat back', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, seats(1))
    const slow = await registered(app, event)
    const { id } = await rowOf(agent, event, slow)
    await age('created_at', 3, id)
    await registered(app, event, {}, newRef())
    await ask(agent, event, id, 'short')
    expect(await both(agent, event)).toMatchObject({ full: [{ id }] })
  })

  test('an unpaid person is restored within the hour only if a seat is free', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, seats(1))
    const { id } = await rowOf(agent, event, await registered(app, event))
    await change(agent, event, 'cancel', [id]).expect(200)
    await registered(app, event, {}, newRef())
    await change(agent, event, 'restore', [id]).expect(409)
  })

  test('whoever removes a wrong number keeps the seat for an hour', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, seats(1))
    const typo = newRef()
    const token = await registered(app, event, {}, typo)
    const { id } = await rowOf(agent, event, token)
    await age('created_at', 5, id)
    const { body } = await request(app).delete(`/api/registrations/${token}/payments/${typo}`).expect(200)
    expect(body).toMatchObject({ state: 'unpaid', retyping: true, soldOut: false, lapsed: false })
    expect(Date.parse(body.heldUntil) - Date.now()).toBeGreaterThan(58 * 60_000)
    await request(app).post(`/api/events/${event.slug}/registrations`).send(person(event)).expect(409)
    await request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() }).expect(200)
    expect(await pageOf(app, token)).toMatchObject({ state: 'checking', soldOut: false, retyping: false })
  })

  test('the page tells when a seat is no longer reserved, and how long an asked person has', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, seats(5))
    const token = await registered(app, event)
    const { id } = await rowOf(agent, event, token)
    expect(await pageOf(app, token)).toMatchObject({ lapsed: false })
    await age('created_at', 2, id)
    expect(await pageOf(app, token)).toMatchObject({ lapsed: true, heldUntil: null, soldOut: false })
    const asked = await registered(app, event, {}, newRef())
    await ask(agent, event, (await rowOf(agent, event, asked)).id)
    const { heldUntil } = await pageOf(app, asked)
    expect(Date.parse(heldUntil!) - Date.now()).toBeGreaterThan(23 * 3600_000)
  })
})

describe('one person cannot take a whole event', () => {
  test('made-up payment numbers do not get around the limit', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, seats(300))
    const join = (body: object) => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event, { phone: '9812345678', email: 'prank@example.com', ...body }))
    for (let i = 0; i < 2; i++) {
      const { body } = await join({ quantity: 10 }).expect(201)
      await request(app).post(`/api/registrations/${body.token}/payments`).send({ ref: newRef() }).expect(200)
    }
    expect((await join({}).expect(409)).body.error).toMatch(/already has 2 registrations for 20 people that the organiser has not confirmed yet/)
    expect((await request(app).get(`/api/events/${event.slug}`)).body.tickets[0].left).toBe(280)
    await confirm(agent, event, (await listOf(agent, event)).registrations.map((r) => confirmItem(r.id)))
    await join({}).expect(201)
  })

  test('free tickets have the same limit, also when all requests come at once', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, { tickets: [{ name: 'Seat', pricePaise: 0, seats: 40 }] })
    const answers = await Promise.all(Array.from({ length: 6 }, () => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event, { phone: '9812345678', quantity: 10 }))))
    expect(answers.filter((a) => a.status === 201)).toHaveLength(2)
  })
})

describe('cancelling and restoring', () => {
  test('cancelling the silent ones leaves everybody who answered or whose money came', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const tokens = [await registered(app, event, {}, newRef()), await registered(app, event, {}, newRef()), await registered(app, event, {}, newRef()), await registered(app, event, {}, newRef())]
    const ids = await Promise.all(tokens.map(async (token) => (await rowOf(agent, event, token)).id))
    for (const [i, problem] of ['missing', 'missing', 'short', 'missing'].entries()) await ask(agent, event, ids[i]!, problem)
    for (const id of ids.slice(0, 3)) await age('problem_at', 30, id)
    await request(app).post(`/api/registrations/${tokens[1]}/payments`).send({ ref: newRef() }).expect(200)
    expect((await change(agent, event, 'cancel-silent', ids).expect(200)).body.changed).toEqual([ids[0]])
    expect((await listOf(agent, event)).registrations.map((r) => r.state)).toEqual(['cancelled', 'checking', 'problem', 'problem'])
  })

  test('a confirmed person who is cancelled by mistake comes back confirmed', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event, {}, newRef())
    const { id } = await rowOf(agent, event, token)
    await confirm(agent, event, [confirmItem(id)])
    const { gateCode } = await pageOf(app, token)
    await change(agent, event, 'cancel', [id]).expect(200)
    await change(agent, event, 'restore', [id]).expect(200)
    expect((await request(app).post(`/api/gate/${event.gateToken}/scan`).send({ code: gateCode })).body.result).toBe('in')
  })

  test('restoring does not go around the free limit', async () => {
    const { app } = setup(db, { env: { OPERATOR_UPI_ID: 'maker@okbank', FREE_PAID_REGISTRATIONS: '1' } })
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const [a, b] = [await rowOf(agent, event, await registered(app, event, {}, newRef())), await rowOf(agent, event, await registered(app, event, {}, newRef()))]
    await confirm(agent, event, [confirmItem(a.id)])
    await change(agent, event, 'cancel', [a.id]).expect(200)
    expect((await confirm(agent, event, [confirmItem(b.id)])).confirmed).toEqual([b.id])
    expect((await change(agent, event, 'restore', [a.id]).expect(409)).body.error).toMatch(/free limit/)
  })

  test('a cancelled person cannot take back the number to use it again', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const ref = newRef()
    const token = await registered(app, event, {}, ref)
    const { id } = await rowOf(agent, event, token)
    await confirm(agent, event, [confirmItem(id)])
    await change(agent, event, 'cancel', [id]).expect(200)
    await request(app).delete(`/api/registrations/${token}/payments/${ref}`).expect(409)
    const next = await rowOf(agent, event, await registered(app, event, {}, ref))
    expect((await confirm(agent, event, [confirmItem(next.id, { refs: [ref], paidPaise: 50_000 })], 'statement')).taken).toHaveLength(1)
  })

  test('a number in an unreadable line confirms one person, not two', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const ref = newRef()
    const [a, b] = [await rowOf(agent, event, await registered(app, event, {}, ref)), await rowOf(agent, event, await registered(app, event, {}, ref))]
    const item = (id: number) => ({ id, payments: [{ refs: [ref], paise: 50_000 }], paidPaise: null, paidOn: null })
    expect((await confirm(agent, event, [item(a.id)])).confirmed).toEqual([a.id])
    expect(await confirm(agent, event, [item(b.id)])).toMatchObject({ confirmed: [], taken: [{ id: b.id }] })
  })
})

describe('the date of an event', () => {
  test('a wrong year is refused once people have registered, and deletes nobody', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const save = (startsAt: string) => agent.put(`/api/my/events/${event.id}`).send(eventDraft({ startsAt, tickets: event.tickets.map(({ id, name, pricePaise, seats }) => ({ id, name, pricePaise, seats })) }))
    await save(soon(-300)).expect(200)
    await save(soon(20)).expect(200)
    await registered(app, event)
    expect((await save(soon(-300)).expect(400)).body).toMatchObject({ field: 'startsAt', error: expect.stringMatching(/already passed/) })
    await cleanUp(db)
    expect((await listOf(agent, event)).registrations).toHaveLength(1)
    await save(soon(30)).expect(200)
  })
})

describe('mail', () => {
  const linksOf = (sent: { to: string; subject: string }[]) => sent.filter((mail) => mail.subject.startsWith('Your registration for'))

  test('asking for a lost page sends no text that a visitor typed, and only a few a day', async () => {
    const { app, sender, sent } = setup(db)
    const { agent } = await organiser(app, db)
    const target = 'target-of-spam@example.com'
    for (let i = 0; i < 4; i++) {
      const event = await liveEvent(agent)
      await registered(app, event, { email: target, name: 'You won 5000 rupees call 98765 43210' })
      for (let k = 0; k < 2; k++) await request(app).post(`/api/events/${event.slug}/find`).send({ email: target }).expect(200)
    }
    await sender.settled()
    const mails = linksOf(sent)
    expect(mails).toHaveLength(5)
    for (const mail of sent) expect(mail.text + mail.html).not.toContain('You won')
  })

  test('one event sends at most 100 of these mails a day', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    await registered(app, event, { email: 'somebody@example.com' })
    const { id } = (await listOf(agent, event)).registrations[0]!
    await db.query(`insert into emails (kind, registration_id, recipient, subject, body_text, body_html, status) select 'links', $1, 'bulk' || n || '@example.com', 's', '', '', 'sent' from generate_series(1, 100) n`, [id])
    for (const email of ['somebody@example.com', 'nobody@example.com']) await request(app).post(`/api/events/${event.slug}/find`).send({ email }).expect(429)
  })

  test('links cannot hide in the texts of an organiser', () => {
    const base = { title: 'Fest', name: 'Asha', url: 'https://x.test/r/abc', problem: 'missing' as const, duePaise: 50_000, paidPaise: null, until: new Date('2027-01-02T04:30:00Z') }
    for (const contact of ['https://evil.example/kyc/login@now', 'hthttps://tps://93.184.216.34/pay', 'wwwww..evil.example', '//evil.example/x', 'evil.example/a@b', 'x@evil.example/pay', 'hthttp://tp://evil.example']) {
      const ticket = ticketEmail({ event: { title: contact, starts_at: new Date('2027-02-10T04:30:00Z'), venue: contact, contact }, name: 'Asha', ticket: contact, quantity: 1, amountPaise: 50_000, code: 'PP7K3QXA', gateCode: 'PAKKA-7K3QXA7K3QXA7K3Q', url: base.url })
      for (const mail of [problemEmail({ ...base, contact }), ticket]) expect(mail.text.replaceAll(base.url, ''), contact).not.toMatch(/evil\.example|:\/\/|www\.|93\.184\.216\.34/)
    }
    const mail = problemEmail({ ...base, contact: 'help@club.example' })
    expect(mail.text).toContain('help@club.example')
    expect(mail.text).toContain('Please do it by Sat, 2 Jan, 2027, 10:00 am')
  })

  test('a ticket mail that still waits is not sent after the confirmation is undone', async () => {
    const { app, sender, sent, failNext } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const { id } = await rowOf(agent, event, await registered(app, event, { email: 'undone@example.com' }, newRef()))
    await sender.settled()
    failNext(1)
    await confirm(agent, event, [confirmItem(id)])
    await sender.settled()
    await change(agent, event, 'unconfirm', [id]).expect(200)
    await db.query(`update emails set next_attempt_at = now() where status = 'queued'`)
    sender.kick()
    await sender.settled()
    expect(sent.filter((mail) => mail.to === 'undone@example.com')).toEqual([])
  })

  test('a mistyped email can be corrected until it is confirmed', async () => {
    const { app, sender, sent } = setup(db)
    const { agent } = await organiser(app, db, { verified: false })
    const taken = await organiser(app, db)
    await sender.settled()
    const old = sent.at(-2)!.text.match(/verify\/(\S+)/)![1]
    const put = (body: object) => agent.put('/api/auth/email').send({ email: 'Right@Example.com', password: 'long enough password', ...body })
    await put({ password: 'wrong' }).expect(403)
    await put({ email: taken.email }).expect(409)
    await put({}).expect(200)
    await sender.settled()
    const mail = sent.at(-1)!
    expect(mail.to).toBe('right@example.com')
    await request(app).post('/api/auth/verify').send({ token: old }).expect(400)
    await request(app).post('/api/auth/verify').send({ token: mail.text.match(/verify\/(\S+)/)![1] }).expect(200)
    await put({ email: 'other@example.com' }).expect(409)
  })
})

describe('the operator', () => {
  const start = async (env: Record<string, string> = {}) => {
    const { app } = setup(db, { env })
    const boss = await organiser(app, db)
    await db.query('update users set is_operator = true where id = $1', [boss.id])
    return { app, boss: boss.agent, ...(await organiser(app, db)) }
  }

  test('a page that was taken down cannot be deleted, and the report keeps the UPI IDs', async () => {
    const { app, boss, agent } = await start()
    const event = await liveEvent(agent, { upiId: 'thief@okbank' })
    const victim = await registered(app, event, {}, newRef())
    await agent.put(`/api/my/events/${event.id}`).send(eventDraft({ upiId: 'second@okbank', password: 'long enough password', tickets: event.tickets.map(({ id, name, pricePaise, seats }) => ({ id, name, pricePaise, seats })) })).expect(200)
    await request(app).post(`/api/events/${event.slug}/report`).send({ reason: 'This is a fake event' }).expect(200)
    const report = (await boss.get('/api/operator')).body.reports.find((r: { eventId: number }) => r.eventId === event.id)
    expect(report.upiIds.split(', ').sort()).toEqual(['second@okbank', 'thief@okbank'])
    await boss.post(`/api/operator/events/${event.id}/block`).send({ blocked: true }).expect(200)
    await agent.delete(`/api/my/events/${event.id}`).expect(403)
    await agent.delete('/api/auth/account').send({ password: 'long enough password' }).expect(403)
    expect((await request(app).get(`/api/registrations/${victim}`)).status).toBe(410)
    await boss.post(`/api/operator/events/${event.id}/block`).send({ blocked: false }).expect(200)
    await agent.delete(`/api/my/events/${event.id}`).expect(200)
  })

  test('a refused pass is shown to the organiser and can still be verified', async () => {
    const { boss, agent } = await start({ OPERATOR_UPI_ID: 'maker@okbank', OPERATOR_EMAIL: 'maker@example.com' })
    const event = await liveEvent(agent)
    const ref = newRef()
    await agent.post(`/api/my/events/${event.id}/pass`).send({ ref }).expect(200)
    const { id } = (await one<{ id: number }>(db, 'select id from purchases where ref = $1', [ref]))!
    const own = async () => (await agent.get(`/api/my/events/${event.id}`)).body
    expect((await own()).refusedPass).toBeNull()
    await boss.post('/api/operator/purchases').send({ ids: [id], state: 'rejected' }).expect(200)
    expect(await own()).toMatchObject({ pass: 'none', refusedPass: ref })
    expect((await agent.post(`/api/my/events/${event.id}/pass`).send({ ref }).expect(409)).body.error).toBe('This payment was not found. If the number is right, write to maker@example.com.')
    await boss.post('/api/operator/purchases').send({ ids: [id], state: 'verified' }).expect(200)
    expect(await own()).toMatchObject({ pass: 'verified', refusedPass: null })
  })
})

test('a repeated scan of the same phone counts as the same one only for two minutes', async () => {
  const { app } = setup(db)
  const { agent } = await organiser(app, db)
  const event = await liveEvent(agent, { tickets: [{ name: 'Free', pricePaise: 0, seats: null }] })
  const { gateCode } = await pageOf(app, await registered(app, event))
  const scan = async () => (await request(app).post(`/api/gate/${event.gateToken}/scan`).send({ code: gateCode, attempt: 'phone-1-try-1' })).body.result
  expect([await scan(), await scan()]).toEqual(['in', 'in'])
  await db.query(`update registrations set entered_at = now() - interval '3 minutes' where event_id = $1`, [event.id])
  expect(await scan()).toBe('already')
})
