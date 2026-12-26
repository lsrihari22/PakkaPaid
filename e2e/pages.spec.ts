import { expect, test, type Page } from '@playwright/test'
import { addDays } from '../shared/engine/dates.ts'
import type { EventSummary, OwnEvent } from '../shared/types.ts'
import { hdfc } from '../test/engine/layouts.ts'
import { accessible, credit, refOn, today, watch, withBalance } from './helpers.ts'

async function prepared(page: Page) {
  const email = `pages-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`
  await page.request.post('/api/auth/signup', { data: { email, password: 'correct horse battery', name: 'Photography Club' } })
  const draft = {
    title: 'Night photo walk', description: 'Bring a tripod.', venue: 'North gate', startsAt: `${addDays(today, 9)}T19:00:00+05:30`, closesAt: null, payeeName: 'Asha Rao',
    upiId: 'asha.rao@okbank', upiIsBusiness: false, contact: '9876543210', tickets: [{ name: 'Entry', pricePaise: 30_000, seats: 40 }], questions: [{ label: 'Camera', required: true, options: ['Phone', 'DSLR'] }],
  }
  const { id } = (await (await page.request.post('/api/my/events', { data: draft })).json()) as OwnEvent
  const event = (await (await page.request.post(`/api/my/events/${id}/status`, { data: { status: 'live' } })).json()) as OwnEvent
  const day = addDays(today, -3)
  const [paid, wrong, unknown] = [refOn(day), refOn(day), refOn(day)]
  const swapped = `${wrong.slice(0, 7)}${(Number(wrong[7]) + 1) % 10}${wrong.slice(8)}`
  const answers = { [event.questions[0]!.id]: 'Phone' }
  const post = async (name: string, ref?: string) => {
    const res = await page.request.post(`/api/events/${event.slug}/registrations`, {
      data: { key: crypto.randomUUID(), ticketId: event.tickets[0]!.id, quantity: 1, name, email: 'someone@example.com', phone: '9876501234', answers },
    })
    const { token } = (await res.json()) as { token: string }
    if (ref) await page.request.post(`/api/registrations/${token}/payments`, { data: { ref } })
    return token
  }
  const tokens = { paid: await post('Meera Iyer', paid), typo: await post('Dev Mathew', swapped), missing: await post('Vikram Das', unknown), unpaid: await post('Tanvi Shah') }
  const statement = await hdfc(withBalance([credit(day, paid, 'Meera Iyer'), credit(day, wrong, 'Dev Mathew'), credit(addDays(today, -1), refOn(day), 'Tripod Shop', 4_500)]))
  return { event, tokens, statement: { name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from(statement) } }
}

const noSideways = async (page: Page, name: string) =>
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} scrolls sideways`).toBeLessThanOrEqual(0)

for (const { colorScheme, viewport } of [
  { colorScheme: 'light', viewport: { width: 320, height: 640 } },
  { colorScheme: 'dark', viewport: { width: 1200, height: 800 } },
] as const) {
  test(`every page is accessible and fits, ${colorScheme}, ${viewport.width} px wide`, async ({ browser }) => {
    const context = await browser.newContext({ colorScheme, viewport, reducedMotion: 'reduce', hasTouch: viewport.width < 600 })
    const visitor = await browser.newContext({ colorScheme, viewport, reducedMotion: 'reduce', hasTouch: viewport.width < 600 })
    const page = await context.newPage()
    const guest = await visitor.newPage()
    const problems = [watch(page), watch(guest)]
    const { event, tokens, statement } = await prepared(page)
    const look = async (view: Page, name: string, path: string, heading: string | RegExp) => {
      await view.goto(path)
      await expect(view.getByRole('heading', { name: heading }).first()).toBeVisible()
      await accessible(view, name)
      await noSideways(view, name)
    }

    await Promise.all([
      (async () => {
        await look(guest, 'start', '/', 'Know who really paid.')
        await look(guest, 'login', '/login', 'Log in')
        await look(guest, 'signup', '/signup', 'Create your account')
        await look(guest, 'privacy', '/privacy', 'Privacy')
        await look(guest, 'terms', '/terms', 'Terms')
        await look(guest, 'event', `/e/${event.slug}`, 'Night photo walk')
        await guest.getByRole('button', { name: 'Report this page' }).click()
        await accessible(guest, 'report dialog')
        await look(guest, 'pay', `/r/${tokens.unpaid}`, 'Pay ₹300')
        await guest.getByText('Where do I find it?').click()
        await accessible(guest, 'pay, help open')
        await look(guest, 'checking', `/r/${tokens.missing}`, 'Your payment is being checked')
        await look(guest, 'checker', '/check', /Check who paid/)
        await guest.getByRole('button', { name: 'Try it with sample files' }).click()
        await expect(guest.getByRole('heading', { name: /really paid/ })).toBeVisible()
        await accessible(guest, 'checker results')
        await noSideways(guest, 'checker results')
        await look(guest, 'unknown page', '/nothing-here', 'Page not found')
      })(),
      (async () => {
        await look(page, 'events', '/app', 'My events')
        await look(page, 'new event', '/app/new', 'New event')
        await look(page, 'edit event', `/app/events/${event.id}/edit`, 'Edit event')
        await look(page, 'account', '/app/account', 'Account')
        await look(page, 'manage', `/app/events/${event.id}`, 'Night photo walk')
        for (const name of ['Share', 'Gate', 'More']) {
          await page.getByRole('button', { name, exact: true }).click()
          await expect(page.getByRole('dialog')).toBeVisible()
          await accessible(page, `${name} dialog`)
          await noSideways(page, `${name} dialog`)
          await page.getByRole('button', { name: 'Close', exact: true }).click()
        }
        await page.getByRole('button', { name: /Dev Mathew/ }).click()
        await accessible(page, 'person dialog')
        await look(page, 'check', `/app/events/${event.id}/check`, 'Check payments')
        await page.locator('input[type=file]').setInputFiles(statement)
        await expect(page.getByRole('heading', { name: '1 of 3 really paid' })).toBeVisible()
        await accessible(page, 'check results')
        await noSideways(page, 'check results')
        await page.getByRole('button', { name: 'Confirm this person' }).click()
        await expect(page.getByText('1 person confirmed.')).toBeVisible()
        await page.getByRole('region', { name: 'Not in the statement' }).getByRole('button', { name: 'Ask them to fix it' }).click()
        await expect(page.getByText('1 person sees on their page')).toBeVisible()
        await accessible(page, 'after confirming')
        await look(page, 'ticket', `/r/${tokens.paid}`, 'Night photo walk')
        await look(page, 'problem', `/r/${tokens.missing}`, 'Your payment needs a look')
        await page.goto(`/gate/${event.gateToken}`)
        await page.getByRole('searchbox').fill('meera')
        await page.getByRole('button', { name: 'Let in' }).click()
        await expect(page.getByRole('heading', { name: 'Come in' })).toBeVisible()
        await accessible(page, 'gate, come in')
        await expect(page.getByText(/Inside since/)).toBeVisible()
        await expect(page.getByRole('heading', { name: 'Come in' })).toHaveCount(0)
        await accessible(page, 'gate')
        await noSideways(page, 'gate')
      })(),
    ])
    expect(problems.flat()).toEqual([])
    await Promise.all([context.close(), visitor.close()])
  })
}

test('one organiser cannot open the event of another', async ({ page, browser }) => {
  const { event } = await prepared(page)
  const other = await (await browser.newContext()).newPage()
  await prepared(other)
  await other.goto(`/app/events/${event.id}`)
  await expect(other.getByRole('heading', { name: 'Not found' })).toBeVisible()
  const own = (await (await other.request.get('/api/my/events')).json()) as EventSummary[]
  expect(own.map((one) => one.id)).not.toContain(event.id)
})

test('a wrong phone number is explained next to the field', async ({ page }) => {
  const { event } = await prepared(page)
  await page.goto(`/e/${event.slug}`)
  await page.getByLabel('Name', { exact: true }).fill('Late Person')
  await page.getByLabel('WhatsApp number').fill('123')
  await page.getByLabel('Email').fill('late@example.com')
  await page.getByLabel('Camera').selectOption('Phone')
  await page.getByRole('button', { name: 'Register, then pay ₹300' }).click()
  await expect(page.getByLabel('WhatsApp number')).toHaveAccessibleDescription('Enter a 10-digit mobile number')
  await page.getByLabel('WhatsApp number').fill('+91 98765 01234')
  await page.getByRole('button', { name: 'Register, then pay ₹300' }).click()
  await expect(page.getByRole('heading', { name: 'Pay ₹300' })).toBeVisible()
})
