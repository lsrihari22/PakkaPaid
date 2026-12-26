import request from 'supertest'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { loadConfig } from '../../server/config.ts'
import type { Db } from '../../server/db.ts'
import { createTestDb, liveEvent, newRef, organiser, setup } from './helpers.ts'

let db: Db
let drop: () => Promise<void>
beforeAll(async () => ({ db, drop } = await createTestDb()))
afterAll(() => drop())

const tokenIn = (text: string) => /\/(?:verify|reset)\/([\w-]+)/.exec(text)![1]!

describe('accounts', () => {
  test('sign up, confirm the email, log out and in again', async () => {
    const { app, sender, sent } = setup(db)
    const agent = request.agent(app)
    const signup = await agent.post('/api/auth/signup').send({ email: ' Club@Example.com ', password: 'long enough password', name: 'Club' }).expect(201)
    expect(signup.get('set-cookie')![0]).toMatch(/HttpOnly.*SameSite=Lax/i)
    expect((await agent.get('/api/app')).body.me).toEqual({ email: 'club@example.com', name: 'Club', verified: false, operator: false })
    await sender.settled()
    expect(sent[0]!.to).toBe('club@example.com')
    const token = tokenIn(sent[0]!.text)
    await agent.post('/api/auth/verify').send({ token }).expect(200)
    await agent.post('/api/auth/verify').send({ token }).expect(400)
    expect((await agent.get('/api/app')).body.me.verified).toBe(true)
    await agent.post('/api/auth/logout').expect(200)
    expect((await agent.get('/api/app')).body.me).toBeNull()
    await agent.post('/api/auth/login').send({ email: 'club@example.com', password: 'wrong password' }).expect(400)
    await agent.post('/api/auth/login').send({ email: 'club@example.com', password: 'long enough password' }).expect(200)
    await request(app).post('/api/auth/signup').send({ email: 'club@example.com', password: 'long enough password', name: 'Club' }).expect(409)
  })

  test('a password reset works once, and ends other sessions', async () => {
    const { app, sender, sent } = setup(db)
    const { agent, email } = await organiser(app, db)
    await request(app).post('/api/auth/forgot').send({ email }).expect(200)
    await request(app).post('/api/auth/forgot').send({ email: 'nobody@example.com' }).expect(200)
    await sender.settled()
    const resets = sent.filter((mail) => mail.text.includes('/reset/'))
    expect(resets).toHaveLength(1)
    const body = { token: tokenIn(resets[0]!.text), password: 'a brand new password' }
    await request(app).post('/api/auth/reset').send(body).expect(200)
    await request(app).post('/api/auth/reset').send(body).expect(400)
    expect((await agent.get('/api/app')).body.me).toBeNull()
    await request(app).post('/api/auth/login').send({ email, password: 'a brand new password' }).expect(200)
  })

  test('expired links are refused', async () => {
    const { app, sender, sent } = setup(db)
    const { email } = await organiser(app, db)
    await request(app).post('/api/auth/forgot').send({ email })
    await sender.settled()
    await db.query("update account_tokens set expires_at = now() - interval '1 minute'")
    await request(app).post('/api/auth/reset').send({ token: tokenIn(sent.at(-1)!.text), password: 'a brand new password' }).expect(400)
  })

  test('without email the app still works, and says it cannot reset passwords', async () => {
    const { app } = setup(db, { mail: false })
    const { agent, email } = await organiser(app, db, { verified: false })
    expect((await agent.get('/api/app')).body).toMatchObject({ mail: false, me: { verified: true } })
    await request(app).post('/api/auth/forgot').send({ email }).expect(409)
  })

  test('changing the password needs the current one; deleting the account removes everything', async () => {
    const { app } = setup(db)
    const { agent, id } = await organiser(app, db)
    await agent.put('/api/auth/account').send({ name: 'New name', password: 'wrong', newPassword: 'a brand new password' }).expect(403)
    await agent.put('/api/auth/account').send({ name: 'New name', password: 'long enough password', newPassword: 'a brand new password' }).expect(200)
    expect((await agent.get('/api/app')).body.me.name).toBe('New name')
    await agent.delete('/api/auth/account').send({ password: 'long enough password' }).expect(403)
    await agent.delete('/api/auth/account').send({ password: 'a brand new password' }).expect(200)
    expect((await db.query('select 1 from users where id = $1', [id])).rowCount).toBe(0)
  })

  test('a pass stays in the books when the account is deleted, and its number cannot buy another one', async () => {
    const { app } = setup(db, { env: { OPERATOR_UPI_ID: 'maker@okbank' } })
    const [buyer, next, boss] = [await organiser(app, db), await organiser(app, db), await organiser(app, db)]
    await db.query('update users set is_operator = true where id = $1', [boss.id])
    const [event, other] = [await liveEvent(buyer.agent), await liveEvent(next.agent)]
    const ref = newRef()
    await buyer.agent.post(`/api/my/events/${event.id}/pass`).send({ ref }).expect(200)
    await buyer.agent.delete('/api/auth/account').send({ password: 'long enough password' }).expect(200)
    await next.agent.post(`/api/my/events/${other.id}/pass`).send({ ref }).expect(409)
    const { purchases } = (await boss.agent.get('/api/operator')).body
    expect(purchases).toMatchObject([{ ref, organiser: 'Deleted account', eventTitle: 'Robowars 2027', amountPaise: 29_900 }])
    await boss.agent.post('/api/operator/purchases').send({ ids: [purchases[0].id], state: 'verified' }).expect(200)
  })

  test('requests from other websites are refused', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    await agent.post('/api/auth/logout').set('Origin', 'https://evil.example').expect(403)
    await agent.post('/api/auth/logout').set('Origin', 'http://pakkapaid.test').expect(200)
  })

  test('guessing a password is slowed down', async () => {
    const { app } = setup(db, { limits: true })
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await request(app).post('/api/auth/login').send({ email: 'x@example.com', password: 'guess' })).status)
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(400))
    expect(statuses.slice(10)).toEqual([429, 429])
    const { body, headers } = await request(app).post('/api/auth/login').send({ email: 'x@example.com', password: 'guess' }).expect(429)
    expect(body.error).toBe('Too many tries. Try again in 15 minutes.')
    expect(Number(headers['retry-after'])).toBeGreaterThan(880)
    await request(app).post('/api/auth/login').send({ email: 'y@example.com', password: 'guess' }).expect(400)
  })

  test('nobody can fill the inbox of somebody else with reset mails', async () => {
    const { app, sender, sent } = setup(db, { limits: true, env: { TRUST_PROXY: '1' } })
    const { email } = await organiser(app, db)
    const statuses: number[] = []
    for (let i = 0; i < 7; i++) statuses.push((await request(app).post('/api/auth/forgot').set('X-Forwarded-For', `203.0.113.${i}`).send({ email: ` ${email.toUpperCase()}` })).status)
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429])
    await sender.settled()
    expect(sent.filter((mail) => mail.text.includes('/reset/')).length).toBeLessThanOrEqual(5)
  })

  test('asking for a lost page is limited for each event and address', async () => {
    const { app } = setup(db, { limits: true, env: { TRUST_PROXY: '1' } })
    let calls = 0
    const ask = async (slug: string) => (await request(app).post(`/api/events/${slug}/find`).set('X-Forwarded-For', `203.0.113.${calls++}`).send({ email: 'lost@example.com' })).status
    expect([await ask('one'), await ask('one'), await ask('one'), await ask('one'), await ask('two')]).toEqual([200, 200, 200, 429, 200])
  })

  test('a wrong UPI ID for passes stops the start', () => {
    expect(() => loadConfig({ OPERATOR_UPI_ID: 'asha' })).toThrow('OPERATOR_UPI_ID is not a UPI ID')
  })

  test('the health check answers while the database is away', async () => {
    const { app } = setup({ query: () => Promise.reject(new Error('no database')) } as unknown as Db)
    expect((await request(app).get('/healthz').expect(200)).body).toEqual({ ok: true })
  })

  test('operator pages do not exist for other people', async () => {
    const { app } = setup(db)
    const { agent, id } = await organiser(app, db)
    await agent.get('/api/operator').expect(404)
    await request(app).get('/api/operator').expect(401)
    await db.query('update users set is_operator = true where id = $1', [id])
    await agent.get('/api/operator').expect(200)
  })
})
