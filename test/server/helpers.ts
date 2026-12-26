import { randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'
import request from 'supertest'
import type { OwnEvent, RegistrationList, TicketPage } from '../../shared/types.ts'
import { createApp } from '../../server/app.ts'
import { loadConfig, type Config } from '../../server/config.ts'
import { createPool, one, type Db } from '../../server/db.ts'
import type { Mailer, Outgoing } from '../../server/mail.ts'
import { migrate } from '../../server/migrate.ts'

const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://pakkapaid:pakkapaid@127.0.0.1:5546/postgres'

const senders: { stop: () => Promise<void> }[] = []

export async function createTestDb() {
  const name = `pakkapaid_test_${randomBytes(6).toString('hex')}`
  const admin = async (sql: string) => {
    const client = new pg.Client({ connectionString: adminUrl })
    await client.connect()
    await client.query(sql)
    await client.end()
  }
  await admin(`create database ${name}`)
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  const db = createPool(url.toString(), 20)
  await migrate(db)
  return {
    db,
    async drop() {
      await Promise.all(senders.map((sender) => sender.stop()))
      await db.end()
      await admin(`drop database ${name} with (force)`)
    },
  }
}

export function fakeMailer(configured = true) {
  const sent: Outgoing[] = []
  let failures = 0
  const mailer: Mailer = {
    configured,
    address: 'noreply@pakkapaid.test',
    async send(message) {
      if (failures > 0) {
        failures--
        throw new Error('mail server said no')
      }
      sent.push(message)
    },
  }
  return { mailer, sent, failNext: (times: number) => void (failures = times) }
}

export interface AppOptions {
  env?: Record<string, string>
  mail?: boolean
  limits?: boolean
  webDir?: string
}

export function setup(db: Db, { env = {}, mail = true, limits = false, webDir }: AppOptions = {}) {
  const config: Config = loadConfig({ BASE_URL: 'http://pakkapaid.test', ...env })
  const post = fakeMailer(mail)
  const { app, sender } = createApp({ db, config, mailer: post.mailer, limits, webDir })
  senders.push(sender)
  return { app, config, sender, ...post }
}

type App = ReturnType<typeof setup>['app']
export type Agent = ReturnType<typeof request.agent>

export async function organiser(app: App, db: Db, options: { verified?: boolean } = {}) {
  const agent = request.agent(app)
  const email = `${randomUUID().slice(0, 8)}@example.com`
  await agent.post('/api/auth/signup').send({ email, password: 'long enough password', name: 'Robotics Club' }).expect(201)
  if (options.verified !== false) await db.query('update users set verified_at = now() where email = $1', [email])
  const { id } = (await one<{ id: number }>(db, 'select id from users where email = $1', [email]))!
  return { agent, email, id }
}

export const soon = (days: number) => new Date(Date.now() + days * 86400_000).toISOString()

export const eventDraft = (change: Record<string, unknown> = {}) => ({
  title: 'Robowars 2027', description: 'Bring your robot.', venue: 'Main hall', startsAt: soon(20), closesAt: null, payeeName: 'Asha Rao', upiId: 'asha@okbank',
  upiIsBusiness: false, contact: '9876543210', tickets: [{ name: 'Entry', pricePaise: 50_000, seats: null }], questions: [], ...change,
})

export async function liveEvent(agent: Agent, change: Record<string, unknown> = {}): Promise<OwnEvent> {
  const { body } = await agent.post('/api/my/events').send(eventDraft(change)).expect(201)
  const live = await agent.post(`/api/my/events/${body.id}/status`).send({ status: 'live' }).expect(200)
  return live.body
}

let people = 0
export const person = (event: OwnEvent, change: Record<string, unknown> = {}) => {
  people++
  return { key: randomUUID(), ticketId: event.tickets[0]!.id, quantity: 1, name: `Person ${people}`, email: `person${people}@example.com`, phone: `98${String(people).padStart(8, '0')}`, answers: {}, ...change }
}

export async function registered(app: App, event: OwnEvent, change: Record<string, unknown> = {}, ref?: string) {
  const { body } = await request(app).post(`/api/events/${event.slug}/registrations`).send(person(event, change)).expect(201)
  const token = body.token as string
  if (ref) await request(app).post(`/api/registrations/${token}/payments`).send({ ref }).expect(200)
  return token
}

export const pageOf = async (app: App, token: string): Promise<TicketPage> => (await request(app).get(`/api/registrations/${token}`).expect(200)).body

export const listOf = async (agent: Agent, event: OwnEvent): Promise<RegistrationList> => (await agent.get(`/api/my/events/${event.id}/registrations`).expect(200)).body

export function confirmItem(id: number, { refs = [], paidPaise = null, paidOn = null }: { refs?: string[]; paidPaise?: number | null; paidOn?: string | null } = {}) {
  return { id, payments: refs.length ? [{ refs, paise: paidPaise ?? 50_000 }] : [], paidPaise, paidOn }
}

let refs = 0
export const newRef = () => `6346${String(++refs).padStart(8, '0')}`
