import request from 'supertest'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { OwnEvent } from '../../shared/types.ts'
import type { Db } from '../../server/db.ts'
import { confirmItem, createTestDb, listOf, liveEvent, organiser, pageOf, registered, setup, type Agent } from './helpers.ts'

let db: Db
let drop: () => Promise<void>
beforeAll(async () => ({ db, drop } = await createTestDb()))
afterAll(() => drop())

async function confirmAll(agent: Agent, event: OwnEvent) {
  const { registrations } = await listOf(agent, event)
  await agent.post(`/api/my/events/${event.id}/confirm`).send({ how: 'manual', items: registrations.map((r) => confirmItem(r.id)) }).expect(200)
}

describe('the gate', () => {
  test('30 phones scan the same ticket at once: one person gets in', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event, { name: 'Rahul Kumar' })
    const scan = (code: string) => request(app).post(`/api/gate/${event.gateToken}/scan`).send({ code })
    await confirmAll(agent, event)
    const { gateCode } = await pageOf(app, token)
    const answers = await Promise.all(Array.from({ length: 30 }, () => scan(gateCode!)))
    expect(answers.filter((a) => a.body.result === 'in')).toHaveLength(1)
    expect(answers.filter((a) => a.body.result === 'already')).toHaveLength(29)
    expect((await request(app).get(`/api/gate/${event.gateToken}`)).body).toMatchObject({ title: 'Robowars 2027', entered: 1, expected: 1 })
    const { person } = (await scan(gateCode!)).body
    await request(app).post(`/api/gate/${event.gateToken}/undo`).send({ id: person.id, count: 1 }).expect(200)
    expect((await scan(gateCode!)).body.result).toBe('in')
  })

  test('a group can enter in parts, but never more than were paid for', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event, { quantity: 4 })
    await confirmAll(agent, event)
    const gate = `/api/gate/${event.gateToken}`
    const scanned = (await request(app).post(`${gate}/scan`).send({ code: (await pageOf(app, token)).gateCode })).body
    expect(scanned).toMatchObject({ result: 'group', person: { quantity: 4, entered: 0 } })
    const enter = (count: number) => request(app).post(`${gate}/enter`).send({ id: scanned.person.id, count })
    await enter(3).expect(200)
    expect((await enter(2).expect(409)).body.error).toBe('Only 1 more can enter on this ticket.')
    const answers = await Promise.all([enter(1), enter(1), enter(1)])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409])
  })

  test('a repeated request after a lost answer lets the same person in, not a second one', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const tokens = [await registered(app, event), await registered(app, event, { quantity: 4 })]
    await confirmAll(agent, event)
    const [single, group] = await Promise.all(tokens.map((token) => pageOf(app, token)))
    const gate = `/api/gate/${event.gateToken}`
    const scan = async (attempt: string) => (await request(app).post(`${gate}/scan`).send({ code: single!.gateCode, attempt }).expect(200)).body.result
    expect(await Promise.all([scan('phone-1-try-1'), scan('phone-1-try-1'), scan('phone-1-try-1')])).toEqual(['in', 'in', 'in'])
    expect(await scan('phone-2-try-1')).toBe('already')
    expect(await scan('phone-1-try-2')).toBe('already')

    const { person } = (await request(app).post(`${gate}/scan`).send({ code: group!.gateCode, attempt: 'phone-1-try-3' })).body
    expect(person).toMatchObject({ quantity: 4, entered: 0 })
    const send = async (path: string, count: number, attempt: string) => (await request(app).post(`${gate}/${path}`).send({ id: person.id, count, attempt }).expect(200)).body.entered
    expect(await Promise.all([send('enter', 2, 'phone-1-try-4'), send('enter', 2, 'phone-1-try-4')])).toEqual([2, 2])
    expect(await send('enter', 1, 'phone-1-try-5')).toBe(3)
    expect(await send('undo', 1, 'phone-1-try-6')).toBe(2)
    expect(await send('undo', 1, 'phone-1-try-6')).toBe(2)
    expect((await request(app).get(gate)).body).toMatchObject({ entered: 3, expected: 5 })
  })

  test('unpaid, cancelled, unknown and foreign tickets are refused with the reason', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const [event, other] = [await liveEvent(agent), await liveEvent(agent)]
    const tokens = [await registered(app, event), await registered(app, event)]
    const foreign = await registered(app, other)
    await confirmAll(agent, event)
    await confirmAll(agent, other)
    const codes = await Promise.all([...tokens, foreign].map(async (token) => (await pageOf(app, token)).gateCode!))
    const { registrations } = await listOf(agent, event)
    await agent.post(`/api/my/events/${event.id}/change`).send({ action: 'unconfirm', ids: [registrations[0]!.id] })
    await agent.post(`/api/my/events/${event.id}/change`).send({ action: 'cancel', ids: [registrations[1]!.id] })
    const results = []
    for (const code of [...codes, 'PAKKA-NOTREAL000000000', 'upi://pay?pa=x@y']) results.push((await request(app).post(`/api/gate/${event.gateToken}/scan`).send({ code })).body.result)
    expect(results).toEqual(['unpaid', 'cancelled', 'other-event', 'unknown', 'unknown'])
    await request(app).post(`/api/gate/${event.gateToken}/enter`).send({ id: registrations[0]!.id, count: 1 }).expect(409)
  })

  test('volunteers can search, but see no phone or email', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    await registered(app, event, { name: 'Priya 100% Sharma', phone: '9000012345', email: 'secret@example.com' })
    await registered(app, event, { name: 'Imran Khan' })
    const search = async (q: string) => (await request(app).get(`/api/gate/${event.gateToken}/people`).query({ q })).body
    const [row] = (await listOf(agent, event)).registrations
    for (const q of ['priya', '2345', '90000 12345', row!.code.toLowerCase(), '100%']) expect((await search(q)).map((p: { name: string }) => p.name), q).toEqual(['Priya 100% Sharma'])
    for (const q of ['12345', '0001', '900001', '000123']) expect(await search(q), q).toEqual([])
    expect(await search('%')).toEqual([])
    expect(await search('__')).toEqual([])
    expect(JSON.stringify(await search('priya'))).not.toMatch(/9000012345|secret/)
  })

  test('a new gate link switches the old one off', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const { body } = await agent.post(`/api/my/events/${event.id}/gate`).expect(200)
    expect(body.gateToken).not.toBe(event.gateToken)
    await request(app).get(`/api/gate/${event.gateToken}`).expect(404)
    await request(app).get(`/api/gate/${body.gateToken}`).expect(200)
  })

  test('someone who is inside cannot be cancelled or unconfirmed', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent)
    const token = await registered(app, event)
    await confirmAll(agent, event)
    await request(app).post(`/api/gate/${event.gateToken}/scan`).send({ code: (await pageOf(app, token)).gateCode })
    const ids = (await listOf(agent, event)).registrations.map((r) => r.id)
    for (const action of ['cancel', 'unconfirm']) expect((await agent.post(`/api/my/events/${event.id}/change`).send({ action, ids })).body.changed).toEqual([])
  })
})
