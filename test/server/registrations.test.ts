import request from 'supertest'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Db } from '../../server/db.ts'
import { confirmItem, createTestDb, listOf, liveEvent, newRef, organiser, pageOf, person, registered, setup } from './helpers.ts'

let db: Db
let drop: () => Promise<void>
beforeAll(async () => ({ db, drop } = await createTestDb()))
afterAll(() => drop())

describe('registering', () => {
  test('from form to payment number', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event, { quantity: 2, phone: '+91 98765 01234' })
    const page = await pageOf(app, token)
    expect(page).toMatchObject({ state: 'unpaid', amountPaise: 100_000, quantity: 2, gateCode: null, pay: { upiId: 'asha@okbank', payeeName: 'Asha Rao', business: false } })
    expect(page.code).toMatch(/^PP[A-Z0-9]{6}$/)
    const ref = newRef()
    const paid = await request(app).post(`/api/registrations/${token}/payments`).send({ ref: `UTR ${ref.slice(0, 4)} ${ref.slice(4, 8)} ${ref.slice(8)}`, payerName: 'My father' }).expect(200)
    expect(paid.body).toMatchObject({ state: 'checking', refs: [ref], payerName: 'My father' })
    const [row] = (await listOf(agent, event)).registrations
    expect(row).toMatchObject({ phone: '9876501234', state: 'checking', refs: [ref], payerName: 'My father' })
  })

  test('sending the form twice makes one registration', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const body = person(event)
    const answers = await Promise.all(Array.from({ length: 5 }, () => request(app).post(`/api/events/${event.slug}/registrations`).send(body)))
    expect(new Set(answers.map((a) => a.body.token)).size).toBe(1)
    expect((await listOf(agent, event)).registrations).toHaveLength(1)
  })

  test('40 people race for the last 7 seats: exactly 7 get one', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, { tickets: [{ name: 'Entry', pricePaise: 50_000, seats: 7 }] })
    const answers = await Promise.all(Array.from({ length: 40 }, () => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event))))
    expect(answers.filter((a) => a.status === 201)).toHaveLength(7)
    expect(answers.filter((a) => a.status === 409 && a.body.error === 'Entry is sold out.')).toHaveLength(33)
  })

  test('an unpaid seat is free again after an hour, a claimed one is not', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, { tickets: [{ name: 'Entry', pricePaise: 50_000, seats: 2 }] })
    const slow = await registered(app, event)
    await registered(app, event, {}, newRef())
    await request(app).post(`/api/events/${event.slug}/registrations`).send(person(event)).expect(409)
    await db.query(`update registrations set created_at = now() - interval '61 minutes' where event_id = $1`, [event.id])
    expect((await pageOf(app, slow)).soldOut).toBe(false)
    await registered(app, event)
    await request(app).post(`/api/events/${event.slug}/registrations`).send(person(event)).expect(409)
    expect((await pageOf(app, slow)).soldOut).toBe(true)
    await request(app).post(`/api/registrations/${slow}/payments`).send({ ref: newRef() }).expect(200)
  })

  test('300 students behind one campus address can register within minutes', async () => {
    const { app } = setup(db, { limits: true })
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    for (let i = 0; i < 300; i += 25) await Promise.all(Array.from({ length: 25 }, () => registered(app, event, {}, newRef())))
    expect((await listOf(agent, event)).registrations).toHaveLength(300)
  })

  test('questions, names, phones and group sizes are checked', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, { questions: [{ label: 'Branch', required: true, options: ['CSE', 'ECE'] }, { label: 'Anything else?', required: false, options: [] }] })
    const [branch, other] = event.questions
    const send = (change: Record<string, unknown>) => request(app).post(`/api/events/${event.slug}/registrations`).send(person(event, change))
    expect((await send({}).expect(400)).body.error).toBe('Please answer: Branch')
    await send({ answers: { [branch!.id]: 'MECH' } }).expect(400)
    expect((await send({ answers: { [branch!.id]: 'CSE' }, phone: '12345' }).expect(400)).body).toMatchObject({ field: 'phone', error: 'Enter a 10-digit mobile number' })
    await send({ answers: { [branch!.id]: 'CSE' }, quantity: 11 }).expect(400)
    await send({ answers: { [branch!.id]: 'CSE' }, email: 'nope' }).expect(400)
    await send({ answers: { [branch!.id]: 'CSE', [other!.id]: 'Veg food', zzz: 'ignored' } }).expect(201)
    expect((await listOf(agent, event)).registrations[0]!.answers).toEqual({ [branch!.id]: 'CSE', [other!.id]: 'Veg food' })
  })

  test('app IDs are explained, wrong numbers can be replaced', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const token = await registered(app, await liveEvent(agent))
    const send = (ref: string) => request(app).post(`/api/registrations/${token}/payments`).send({ ref })
    expect((await send('T2612121022119876543210').expect(400)).body.error).toMatch(/PhonePe’s own ID/)
    expect((await send('CICAgKDp8ZqXYg').expect(400)).body.error).toMatch(/Google’s own ID/)
    expect((await send('63461234567').expect(400)).body.error).toMatch(/too short/)
    const wrong = newRef()
    await send(wrong).expect(200)
    expect((await request(app).delete(`/api/registrations/${token}/payments/${wrong}`).expect(200)).body).toMatchObject({ state: 'unpaid', refs: [] })
    for (let i = 0; i < 5; i++) await send(newRef()).expect(200)
    await send(newRef()).expect(409)
  })

  test('a phone number with 91 in front is not taken as a payment number', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const token = await registered(app, await liveEvent(agent), { phone: '+91 98765 01234' })
    const { body } = await request(app).post(`/api/registrations/${token}/payments`).send({ ref: '+91 98765 01234' }).expect(400)
    expect(body.error).toContain('phone number')
    expect((await pageOf(app, token)).state).toBe('unpaid')
  })

  test('a free ticket is confirmed at once', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, { upiId: '', payeeName: '', tickets: [{ name: 'Free pass', pricePaise: 0, seats: null }] })
    expect(await pageOf(app, await registered(app, event))).toMatchObject({ state: 'confirmed', gateCode: expect.stringMatching(/^PAKKA-[A-Z0-9]{16}$/) })
  })

  test('lost links are sent only to the address that registered', async () => {
    const { app, sender, sent } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event, { email: 'lost@example.com' })
    await request(app).post(`/api/events/${event.slug}/find`).send({ email: 'lost@example.com' }).expect(200)
    await request(app).post(`/api/events/${event.slug}/find`).send({ email: 'stranger@example.com' }).expect(200)
    await sender.settled()
    expect(sent.filter((mail) => mail.text.includes('/r/')).map((mail) => [mail.to, mail.text.includes(token)])).toEqual([['lost@example.com', true]])
  })
})

describe('confirming', () => {
  test('a statement confirms people, who get an email with the entry QR', async () => {
    const { app, sender, sent } = setup(db)
    const { agent, email } = await organiser(app, db)
    const event = await liveEvent(agent)
    const ref = newRef()
    const token = await registered(app, event, { name: 'Rahul Kumar', email: 'rahul@example.com' }, ref)
    const [row] = (await listOf(agent, event)).registrations
    const body = { how: 'statement', items: [confirmItem(row!.id, { refs: [ref], paidPaise: 50_000, paidOn: '2026-12-12' })] }
    expect((await agent.post(`/api/my/events/${event.id}/confirm`).send(body).expect(200)).body).toEqual({ confirmed: [row!.id], waiting: 0, taken: [], full: [], mailed: 1 })
    expect((await agent.post(`/api/my/events/${event.id}/confirm`).send(body).expect(200)).body).toEqual({ confirmed: [], waiting: 0, taken: [], full: [], mailed: 0 })
    expect((await listOf(agent, event)).registrations[0]).toMatchObject({ state: 'confirmed', confirmedHow: 'statement', confirmedRefs: [ref], paidPaise: 50_000, paidOn: '2026-12-12' })
    const page = await pageOf(app, token)
    expect(page.gateCode).toMatch(/^PAKKA-/)
    await sender.settled()
    const mail = sent.find((m) => m.to === 'rahul@example.com')!
    expect(mail).toMatchObject({ subject: 'Your ticket for Robowars 2027', replyTo: email, from: { name: 'PakkaPaid' } })
    expect(mail.qr!.subarray(1, 4).toString()).toBe('PNG')
    expect(mail.text).toContain(`http://pakkapaid.test/r/${token}`)
    await request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() }).expect(409)
    const history = (await agent.get(`/api/my/registrations/${row!.id}/history`).expect(200)).body
    expect(history.map((h: { kind: string }) => h.kind)).toEqual(['registered', 'payment-given', 'confirmed'])
  })

  test('emails are not sent for organisers who never confirmed their own address', async () => {
    const { app, sender, sent } = setup(db)
    const { agent, id } = await organiser(app, db)
    const event = await liveEvent(agent)
    await registered(app, event, {}, newRef())
    await db.query('update users set verified_at = null where id = $1', [id])
    const [row] = (await listOf(agent, event)).registrations
    await agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'manual', items: [confirmItem(row!.id)] }).expect(200)
    await sender.settled()
    expect(sent.filter((m) => m.subject.startsWith('Your ticket'))).toHaveLength(0)
  })

  test('a problem is shown to the person, who can correct the number', async () => {
    const { app, sender, sent } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event, { email: 'typo@example.com' }, newRef())
    const [row] = (await listOf(agent, event)).registrations
    const send = () => agent.post(`/api/my/events/${event.id}/problems`).send({ items: [{ id: row!.id, problem: 'missing', paidPaise: null }] }).expect(200)
    expect((await send()).body.changed).toEqual([row!.id])
    expect((await send()).body.changed).toEqual([])
    expect(await pageOf(app, token)).toMatchObject({ state: 'problem', problem: 'missing' })
    await sender.settled()
    expect(sent.filter((m) => m.to === 'typo@example.com')).toHaveLength(1)
    const fixed = await request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() }).expect(200)
    expect(fixed.body).toMatchObject({ state: 'checking', problem: null })
  })

  test('undo, cancel and restore', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event, {}, newRef())
    const [row] = (await listOf(agent, event)).registrations
    const change = (action: string) => agent.post(`/api/my/events/${event.id}/change`).send({ action, ids: [row!.id] }).expect(200)
    await agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'manual', items: [confirmItem(row!.id)] }).expect(200)
    await change('unconfirm')
    expect(await pageOf(app, token)).toMatchObject({ state: 'checking', gateCode: null })
    await change('cancel')
    expect((await pageOf(app, token)).state).toBe('cancelled')
    await request(app).post(`/api/registrations/${token}/payments`).send({ ref: newRef() }).expect(409)
    await change('restore')
    expect((await pageOf(app, token)).state).toBe('checking')
  })

  test('numbers used in other events of the same organiser are reported', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const other = await organiser(app, db)
    const [first, second] = [await liveEvent(agent, { title: 'First event' }), await liveEvent(agent)]
    const typed = newRef()
    const real = newRef()
    await registered(app, first, {}, typed)
    const [row] = (await listOf(agent, first)).registrations
    await agent.post(`/api/my/events/${first.id}/confirm`).send({ how: 'statement', items: [confirmItem(row!.id, { refs: [real], paidPaise: 50_000 })] }).expect(200)
    expect((await listOf(agent, second)).usedElsewhere).toEqual([{ id: row!.id, ref: real, paise: 50_000, where: 'First event' }])
    expect((await listOf(other.agent, await liveEvent(other.agent))).usedElsewhere).toEqual([])
    await agent.post(`/api/my/events/${first.id}/change`).send({ action: 'cancel', ids: [row!.id] }).expect(200)
    expect((await listOf(agent, second)).usedElsewhere).toEqual([{ id: row!.id, ref: real, paise: 50_000, where: 'First event' }])
  })
})

describe('the free limit and the pass', () => {
  const env = { OPERATOR_UPI_ID: 'maker@okbank', FREE_PAID_REGISTRATIONS: '3', PASS_RUPEES: '299' }

  test('registrations never stop, confirming does until there is a pass', async () => {
    const { app } = setup(db, { env })
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    for (let i = 0; i < 5; i++) await registered(app, event, {}, newRef())
    const { registrations } = await listOf(agent, event)
    const items = registrations.map((r) => confirmItem(r.id, { refs: r.refs, paidPaise: 50_000 }))
    const [a, b] = await Promise.all([1, 2].map(() => agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'statement', items }).expect(200)))
    expect(a!.body.confirmed.length + b!.body.confirmed.length).toBe(3)
    expect((await agent.get(`/api/my/events/${event.id}`)).body).toMatchObject({ pass: 'none', paidConfirmed: 3 })

    expect((await agent.get(`/api/my/events/${event.id}/pass`)).body).toMatchObject({ pricePaise: 29_900, upiId: 'maker@okbank' })
    const ref = newRef()
    expect((await agent.post(`/api/my/events/${event.id}/pass`).send({ ref }).expect(200)).body.pass).toBe('claimed')
    expect((await agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'statement', items }).expect(200)).body).toMatchObject({ waiting: 0 })
    expect((await agent.get(`/api/my/events/${event.id}`)).body.paidConfirmed).toBe(5)

    const second = await liveEvent(agent)
    await agent.post(`/api/my/events/${second.id}/pass`).send({ ref }).expect(409)
  })

  test('the operator verifies or refuses; a refused buyer must wait next time', async () => {
    const { app } = setup(db, { env })
    const { agent } = await organiser(app, db)
    const boss = await organiser(app, db)
    await db.query('update users set is_operator = true where id = $1', [boss.id])
    const event = await liveEvent(agent)
    const passOf = async () => (await agent.get(`/api/my/events/${event.id}`)).body.pass
    const buy = async () => {
      const ref = newRef()
      await agent.post(`/api/my/events/${event.id}/pass`).send({ ref }).expect(200)
      const { purchases } = (await boss.agent.get('/api/operator')).body
      return purchases.find((p: { ref: string }) => p.ref === ref).id as number
    }
    const fake = await buy()
    expect(await passOf()).toBe('claimed')
    await boss.agent.post('/api/operator/purchases').send({ ids: [fake], state: 'rejected' }).expect(200)
    expect(await passOf()).toBe('none')
    const real = await buy()
    expect(await passOf()).toBe('waiting')
    await boss.agent.post('/api/operator/purchases').send({ ids: [real], state: 'verified' }).expect(200)
    expect(await passOf()).toBe('verified')
  })

  test('nothing is limited when no operator UPI ID is set', async () => {
    const { app } = setup(db, { env: { FREE_PAID_REGISTRATIONS: '1' } })
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    for (let i = 0; i < 3; i++) await registered(app, event, {}, newRef())
    const items = (await listOf(agent, event)).registrations.map((r) => confirmItem(r.id))
    expect((await agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'manual', items }).expect(200)).body.confirmed).toHaveLength(3)
    await agent.get(`/api/my/events/${event.id}/pass`).expect(404)
  })
})
