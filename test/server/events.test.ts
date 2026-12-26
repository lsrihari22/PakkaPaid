import request from 'supertest'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Db } from '../../server/db.ts'
import { createTestDb, eventDraft, listOf, liveEvent, organiser, registered, setup, soon } from './helpers.ts'

let db: Db
let drop: () => Promise<void>
beforeAll(async () => ({ db, drop } = await createTestDb()))
afterAll(() => drop())

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)])

describe('events', () => {
  test('a draft is private; publishing opens the page', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const { body } = await agent.post('/api/my/events').send(eventDraft({ questions: [{ label: 'Branch', required: true, options: ['CSE', 'ECE'] }] })).expect(201)
    const own = (await agent.get(`/api/my/events/${body.id}`)).body
    expect(own.slug).toMatch(/^robowars-2027-[a-z0-9]{5}$/)
    await request(app).get(`/api/events/${own.slug}`).expect(404)
    expect((await agent.get(`/api/events/${own.slug}`)).body).toMatchObject({ preview: true, closed: 'draft' })
    await agent.post(`/api/my/events/${body.id}/status`).send({ status: 'live' }).expect(200)
    const page = (await request(app).get(`/api/events/${own.slug}`).expect(200)).body
    expect(page).toMatchObject({ title: 'Robowars 2027', organiser: 'Robotics Club', closed: null, tickets: [{ name: 'Entry', pricePaise: 50_000, left: null }] })
    expect(JSON.stringify(page)).not.toMatch(/gateToken|okbank|@example/)
  })

  test('publishing needs a confirmed email when the server can send one', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db, { verified: false })
    const { body } = await agent.post('/api/my/events').send(eventDraft()).expect(201)
    const refused = await agent.post(`/api/my/events/${body.id}/status`).send({ status: 'live' }).expect(403)
    expect(refused.body.error).toMatch(/Confirm your email/)
  })

  test('paid tickets need a UPI ID, free events do not', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const bad = await agent.post('/api/my/events').send(eventDraft({ upiId: 'not a upi id' })).expect(400)
    expect(bad.body).toMatchObject({ field: 'upiId' })
    await agent.post('/api/my/events').send(eventDraft({ upiId: '', payeeName: '', tickets: [{ name: 'Free', pricePaise: 0, seats: 10 }] })).expect(201)
    await agent.post('/api/my/events').send(eventDraft({ tickets: [] })).expect(400)
    await agent.post('/api/my/events').send(eventDraft({ tickets: [{ name: 'Gold', pricePaise: 100_000_01, seats: null }] })).expect(400)
  })

  test('one organiser cannot see or touch the event of another', async () => {
    const { app } = setup(db)
    const [one, two] = [await organiser(app, db), await organiser(app, db)]
    const event = await liveEvent(one.agent)
    await registered(app, event)
    const { registrations } = await listOf(one.agent, event)
    const target = registrations[0]!.id
    const calls = [
      two.agent.get(`/api/my/events/${event.id}`), two.agent.put(`/api/my/events/${event.id}`).send(eventDraft()), two.agent.delete(`/api/my/events/${event.id}`),
      two.agent.post(`/api/my/events/${event.id}/status`).send({ status: 'closed' }), two.agent.post(`/api/my/events/${event.id}/gate`), two.agent.delete(`/api/my/events/${event.id}/poster`),
      two.agent.get(`/api/my/events/${event.id}/registrations`), two.agent.post(`/api/my/events/${event.id}/change`).send({ action: 'cancel', ids: [target] }),
      two.agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'manual', items: [{ id: target, refs: [], paidPaise: null, paidOn: null }] }),
      two.agent.post(`/api/my/events/${event.id}/problems`).send({ items: [{ id: target, problem: 'missing', paidPaise: null }] }),
      two.agent.post(`/api/my/events/${event.id}/checks`).send({ coveredTo: null, paymentsRead: 1, summary: {} }), two.agent.post(`/api/my/events/${event.id}/pass`).send({ ref: '634612345678' }),
      two.agent.put(`/api/my/registrations/${target}`).send({ name: 'Hacked', email: 'a@b.co', phone: '9876543210' }), two.agent.get(`/api/my/registrations/${target}/history`),
    ]
    for (const response of await Promise.all(calls)) expect([response.status, response.request.url]).toEqual([404, response.request.url])
    const own = await liveEvent(two.agent)
    const mixed = await two.agent.post(`/api/my/events/${own.id}/confirm`).send({ how: 'manual', items: [{ id: target, refs: [], paidPaise: null, paidOn: null }] }).expect(200)
    expect(mixed.body).toEqual({ confirmed: [], waiting: 0 })
    expect((await listOf(one.agent, event)).registrations[0]).toMatchObject({ state: 'unpaid', name: registrations[0]!.name })
    await request(app).get(`/api/my/events/${event.id}`).expect(401)
  })

  test('changing the UPI ID after people registered needs the password, and is reported by email', async () => {
    const { app, sender, sent } = setup(db)
    const { agent, email } = await organiser(app, db)
    const event = await liveEvent(agent)
    const change = eventDraft({ upiId: 'thief@okbank', tickets: event.tickets.map(({ id, name, pricePaise, seats }) => ({ id, name, pricePaise, seats })) })
    await agent.put(`/api/my/events/${event.id}`).send({ ...change, upiId: 'asha.new@okbank' }).expect(200)
    await registered(app, event)
    const refused = await agent.put(`/api/my/events/${event.id}`).send(change).expect(403)
    expect(refused.body.needPassword).toBe(true)
    await agent.put(`/api/my/events/${event.id}`).send({ ...change, password: 'wrong' }).expect(403)
    expect((await agent.get(`/api/my/events/${event.id}`)).body.upiId).toBe('asha.new@okbank')
    const done = await agent.put(`/api/my/events/${event.id}`).send({ ...change, password: 'long enough password' }).expect(200)
    expect(done.body.upiChangedAt).not.toBeNull()
    await sender.settled()
    expect(sent.filter((mail) => mail.to === email && mail.text.includes('thief@okbank'))).toHaveLength(1)
  })

  test('a removed ticket type with registrations is kept in the list but not sold', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, { tickets: [{ name: 'Solo', pricePaise: 20_000, seats: null }, { name: 'Duo', pricePaise: 35_000, seats: null }] })
    await registered(app, event)
    const [solo] = event.tickets
    const after = (await agent.put(`/api/my/events/${event.id}`).send(eventDraft({ tickets: [{ name: 'Team', pricePaise: 90_000, seats: 5 }] })).expect(200)).body
    expect(after.tickets.map((t: { name: string; archived: boolean }) => [t.name, t.archived])).toEqual([['Team', false], ['Solo', true]])
    expect((await request(app).get(`/api/events/${event.slug}`)).body.tickets).toHaveLength(1)
    await request(app).post(`/api/events/${event.slug}/registrations`).send({ key: 'k'.repeat(10), ticketId: solo!.id, quantity: 1, name: 'Late', email: 'l@example.com', phone: '9876543210', answers: {} }).expect(409)
  })

  test('posters: only real pictures, served safely', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    await agent.put(`/api/my/events/${event.id}/poster`).set('Content-Type', 'image/png').send(Buffer.from('<svg onload=alert(1)>')).expect(400)
    await agent.put(`/api/my/events/${event.id}/poster`).set('Content-Type', 'image/svg+xml').send(Buffer.from('<svg/>')).expect(400)
    await agent.put(`/api/my/events/${event.id}/poster`).set('Content-Type', 'image/jpeg').send(Buffer.alloc(800_000)).expect(413)
    const { body } = await agent.put(`/api/my/events/${event.id}/poster`).set('Content-Type', 'image/png').send(PNG).expect(200)
    const picture = await request(app).get(body.poster).expect(200)
    expect(picture.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" })
    expect((await agent.delete(`/api/my/events/${event.id}/poster`)).body.poster).toBeNull()
  })

  test('registration closes at the chosen time, by hand, and after the event', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const state = async () => (await request(app).get(`/api/events/${event.slug}`)).body.closed
    await db.query('update events set closes_at = now() - interval $$1 minute$$ where id = $1', [event.id])
    expect(await state()).toBe('closed')
    await db.query('update events set closes_at = null, starts_at = now() - interval $$2 days$$ where id = $1', [event.id])
    expect(await state()).toBe('over')
    await db.query('update events set starts_at = $2 where id = $1', [event.id, soon(3)])
    await agent.post(`/api/my/events/${event.id}/status`).send({ status: 'closed' }).expect(200)
    expect(await state()).toBe('closed')
    await agent.delete(`/api/my/events/${event.id}`).expect(200)
    await request(app).get(`/api/events/${event.slug}`).expect(404)
  })

  test('a reported page can be taken down and put back', async () => {
    const { app } = setup(db)
    const { agent, id } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event)
    await request(app).post(`/api/events/${event.slug}/report`).send({ reason: 'This is not the real club' }).expect(200)
    const boss = await organiser(app, db)
    await db.query('update users set is_operator = true where id = $1', [boss.id])
    const { reports } = (await boss.agent.get('/api/operator')).body
    expect(reports[0]).toMatchObject({ eventId: event.id, reason: 'This is not the real club', blocked: false })
    await boss.agent.post(`/api/operator/events/${event.id}/block`).send({ blocked: true }).expect(200)
    await request(app).get(`/api/events/${event.slug}`).expect(410)
    expect((await request(app).get(`/api/registrations/${token}`).expect(410)).body.error).toMatch(/Do not pay/)
    await agent.post(`/api/my/events/${event.id}/status`).send({ status: 'live' }).expect(403)
    await boss.agent.post(`/api/operator/events/${event.id}/block`).send({ blocked: false }).expect(200)
    await request(app).get(`/api/events/${event.slug}`).expect(200)
    expect(id).not.toBe(boss.id)
  })
})
