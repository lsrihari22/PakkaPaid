import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { devices, expect, type Browser, type Page } from '@playwright/test'
import pg from 'pg'
import { encode } from 'uqr'
import { indiaDay } from '../shared/dates.ts'
import { addDays } from '../shared/engine/dates.ts'
import type { OwnEvent, RegistrationList } from '../shared/types.ts'
import { random, upiRef, type Payment } from '../test/engine/bank.ts'

export const today = indiaDay()
const numbers = random(Date.now())
export const refOn = (day: string) => upiRef(day, numbers)

export function watch(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()))
  return problems
}

export interface Sent {
  url: string
  method: string
  body: string
}

export function record(page: Page) {
  const sent: Sent[] = []
  page.on('request', (request) => {
    if (/^(blob|data):/.test(request.url())) return
    sent.push({ url: request.url(), method: request.method(), body: request.postDataBuffer()?.toString('latin1') ?? '' })
  })
  return sent
}

export async function signup(page: Page, name = 'Robotics Club') {
  await page.goto('/signup')
  await page.getByLabel('Club or organiser name').fill(name)
  await page.getByLabel('Email').fill(`e2e-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`)
  await page.getByLabel('Password').fill('correct horse battery')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'New event' })).toBeVisible()
}

export async function createEvent(page: Page, title: string) {
  await page.getByLabel('Name', { exact: true }).fill(title)
  await page.getByLabel('Starts').fill(`${addDays(today, 12)}T10:00`)
  await page.getByLabel('Place').fill('Main hall')
  await page.getByLabel('Price in ₹').fill('300')
  await page.getByLabel('UPI ID', { exact: true }).fill('asha.rao@okbank')
  await page.getByLabel('Account name').fill('Asha Rao')
  await page.getByRole('button', { name: 'Save and preview' }).click()
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Open', { exact: true })).toBeVisible()
  const id = page.url().split('/').pop()!
  const event = (await (await page.request.get(`/api/my/events/${id}`)).json()) as OwnEvent
  return event
}

export async function quickEvent(page: Page, change: object = {}) {
  const post = async <T>(path: string, data: object, method = 'POST') => {
    const res = await page.request.fetch(`/api${path}`, { method, data })
    expect(res.ok(), `${path}: ${await res.text()}`).toBe(true)
    return (await res.json()) as T
  }
  await post('/auth/signup', { email: `quick-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, password: 'correct horse battery', name: 'Dance Club' })
  return anotherEvent(page, change)
}

export async function anotherEvent(page: Page, change: object = {}) {
  const draft = {
    title: 'Dance night', description: '', venue: 'Main hall', startsAt: `${addDays(today, 9)}T19:00:00+05:30`, closesAt: null, payeeName: 'Asha Rao', upiId: 'asha.rao@okbank', upiIsBusiness: false,
    contact: '9876543210', tickets: [{ name: 'Entry', pricePaise: 30_000, seats: null }], questions: [], ...change,
  }
  const { id } = (await (await page.request.post('/api/my/events', { data: draft })).json()) as { id: number }
  return (await (await page.request.post(`/api/my/events/${id}/status`, { data: { status: 'live' } })).json()) as OwnEvent
}

export async function sql(page: Page, text: string, values: unknown[]) {
  const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://pakkapaid:pakkapaid@127.0.0.1:5546/postgres')
  url.pathname = `/pakkapaid_demo_${new URL(page.url()).port}`
  const client = new pg.Client({ connectionString: url.toString() })
  await client.connect()
  await client.query(text, values)
  await client.end()
}

export async function phone(browser: Browser, link: string) {
  const { defaultBrowserType: _, ...pixel } = devices['Pixel 7']
  const context = await browser.newContext(pixel)
  const page = await context.newPage()
  await page.goto(link)
  return page
}

export async function registerOnPhone(browser: Browser, event: OwnEvent, name: string, ref?: string) {
  const page = await phone(browser, `/e/${event.slug}`)
  await page.getByLabel('Name', { exact: true }).fill(name)
  await page.getByLabel('WhatsApp number').fill('98765 01234')
  await page.getByLabel('Email').fill(`${name.toLowerCase().replaceAll(' ', '.')}@example.com`)
  await page.getByRole('button', { name: 'Register, then pay ₹300' }).click()
  await expect(page.getByRole('heading', { name: 'Pay ₹300' })).toBeVisible()
  if (ref) await giveNumber(page, ref)
  return page
}

export async function giveNumber(page: Page, ref: string) {
  await page.getByLabel('12-digit UPI number').fill(ref)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your payment is being checked' })).toBeVisible()
}

export function registerFast(page: Page, event: OwnEvent, name: string, ref?: string) {
  return (async () => {
    const res = await page.request.post(`/api/events/${event.slug}/registrations`, {
      data: { key: crypto.randomUUID(), ticketId: event.tickets[0]!.id, quantity: 1, name, email: `${name.toLowerCase().replaceAll(' ', '.')}@example.com`, phone: '9876501234', answers: {} },
    })
    const { token } = (await res.json()) as { token: string }
    if (ref) await page.request.post(`/api/registrations/${token}/payments`, { data: { ref } })
    return token
  })()
}

export const listOf = async (page: Page, event: OwnEvent) => (await (await page.request.get(`/api/my/events/${event.id}/registrations`)).json()) as RegistrationList

export function credit(day: string, ref: string, name: string, paise = 30_000): Payment {
  return { date: day, side: 'credit', paise, ref, name: name.toUpperCase(), upiId: `${name.toLowerCase().replaceAll(' ', '')}@okbank`, bank: 'SBIN', note: 'UPI', balance: 0 }
}

export function withBalance(list: Payment[]) {
  let balance = 900_000
  return [...list].sort((a, b) => a.date.localeCompare(b.date)).map((payment) => ({ ...payment, balance: (balance += payment.side === 'credit' ? payment.paise : -payment.paise) }))
}

export async function accessible(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect.soft(violations.map((one) => `${name}: ${one.id} ${one.nodes.slice(0, 3).map((node) => `${node.target} ${node.failureSummary?.split('\n')[1] ?? ''}`).join(' | ')}`)).toEqual([])
}

export async function cameraShowing(code: string) {
  const { data, size } = encode(code, { ecc: 'M', border: 4 })
  const width = 640
  const height = 480
  const cell = Math.floor((height * 0.8) / size)
  const left = Math.floor((width - cell * size) / 2)
  const top = Math.floor((height - cell * size) / 2)
  const light = Buffer.alloc(width * height, 200)
  for (let y = 0; y < size * cell; y++) {
    for (let x = 0; x < size * cell; x++) light[(top + y) * width + left + x] = data[Math.floor(y / cell)]![Math.floor(x / cell)] ? 30 : 235
  }
  const colour = Buffer.alloc((width * height) / 2, 128)
  const frame = Buffer.concat([Buffer.from('FRAME\n'), light, colour])
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'pakkapaid-')), 'camera.y4m')
  await writeFile(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`), frame, frame, frame, frame, frame]))
  return file
}
