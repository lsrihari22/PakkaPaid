import { expect, test, type Locator, type Page } from '@playwright/test'
import { addDays } from '../shared/engine/dates.ts'
import type { RegistrationList } from '../shared/types.ts'
import { slash } from '../test/engine/bank.ts'
import { hdfc } from '../test/engine/layouts.ts'
import { linesPdf } from '../test/engine/pdf.ts'
import { SHEET_LAYOUTS } from '../test/engine/sheets.ts'
import { accessible, anotherEvent, credit, giveNumber, listOf, phone, quickEvent, refOn, registerFast, sql, today, watch, withBalance } from './helpers.ts'

const day = addDays(today, -3)
const later = () => credit(addDays(today, -1), refOn(day), 'Someone Else')
const pdf = (data: Uint8Array) => ({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from(data) })
const row = (list: Locator, name: string) => list.getByRole('listitem').filter({ has: list.page().getByText(name, { exact: true }) })
const add = async (page: Page, list: Parameters<typeof withBalance>[0]) => page.locator('input[type=file]').setInputFiles(pdf(await hdfc(withBalance(list))))

test('a payment that is used in another event in the meantime is not confirmed without a decision', async ({ page }) => {
  const problems = watch(page)
  const first = await quickEvent(page, { title: 'Salsa workshop' })
  const second = await anotherEvent(page)
  const ref = refOn(day)
  await registerFast(page, first, 'Asha Kulkarni', ref)
  await registerFast(page, second, 'Asha Kulkarni', ref)
  await registerFast(page, second, 'Dev Mathew', refOn(day))
  await page.goto(`/app/events/${second.id}/check`)
  await add(page, [credit(day, ref, 'Asha Kulkarni'), later()])
  await expect(page.getByRole('heading', { name: '1 of 2 really paid' })).toBeVisible()

  const { registrations } = await listOf(page, first)
  const items = [{ id: registrations[0]!.id, payments: [{ refs: [ref], paise: 30_000 }], paidPaise: 30_000, paidOn: day }]
  expect((await page.request.post(`/api/my/events/${first.id}/confirm`, { data: { how: 'statement', items } })).ok()).toBe(true)

  await page.getByRole('button', { name: 'Confirm this person' }).click()
  await expect(page.getByRole('alert')).toContainText('Not confirmed: Asha Kulkarni. The payment was already used for Salsa workshop.')
  const twice = page.getByRole('region', { name: 'Number used twice' })
  await expect(row(twice, 'Asha Kulkarni')).toContainText('It was already used for Salsa workshop.')
  await accessible(page, 'refused confirmation')
  await row(twice, 'Asha Kulkarni').getByRole('button', { name: 'Confirm anyway' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
  expect(problems).toEqual([])
})

test('a statement that can be read in two ways is confirmed one person at a time', async ({ page }) => {
  const problems = watch(page)
  const event = await quickEvent(page)
  const refs = ['900000000002', '900000000003']
  await registerFast(page, event, 'Ravi Shetty', refs[0])
  await registerFast(page, event, 'Meera Iyer', refs[1])
  await page.goto(`/app/events/${event.id}/check`)
  const at = (back: number) => slash(addDays(today, -back))
  await page.locator('input[type=file]').setInputFiles(pdf(await linesPdf([
    '   Date            Particulars                 Amount       Balance',
    `   ${at(6)}                                  300.00       1,500.00`,
    `                   GIVEN BY RAVI ${refs[0]}`,
    `   ${at(5)}                                  300.00       1,800.00`,
    `                   GIVEN BY MEERA ${refs[1]}`,
    `   ${at(4)}                                  300.00       2,100.00`,
  ])))
  await expect(page.getByText(/can be read in two ways/)).toBeVisible()
  const paid = page.getByRole('region', { name: 'Paid', exact: true })
  await expect(paid.getByRole('button', { name: /^Confirm (all|this|\d)/ })).toHaveCount(0)
  const first = page.getByRole('region', { name: 'Probably paid' })
  await expect(row(first, 'Ravi Shetty')).toContainText('does not say if that payment came in or went out')
  await expect(row(first, 'Ravi Shetty').getByRole('link', { name: 'WhatsApp' })).toHaveCount(0)
  await row(paid, 'Meera Iyer').getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
  expect((await listOf(page, event)).registrations.map((r) => r.state)).toEqual(['checking', 'confirmed'])
  expect(problems).toEqual([])
})

test('whoever pays after the last seat is gone is told, and not confirmed by accident', async ({ page, browser }) => {
  const problems = watch(page)
  const event = await quickEvent(page, { tickets: [{ name: 'Entry', pricePaise: 30_000, seats: 1 }] })
  const slow = await registerFast(page, event, 'Tanvi Shah')
  const guest = await phone(browser, `/r/${slow}`)
  await expect(guest.getByText(/Your seat is kept until/)).toBeVisible()
  await page.goto(`/app/events/${event.id}`)
  await sql(page, `update registrations set created_at = now() - interval '2 hours' where event_id = $1`, [event.id])
  const [first, second] = [refOn(day), refOn(day)]
  await registerFast(page, event, 'Vikram Das', first)
  await guest.reload()
  await expect(guest.getByRole('alert')).toContainText('Do not pay now.')
  await expect(guest.getByRole('img', { name: /UPI QR code/ })).toHaveCount(0)
  await guest.getByLabel('12-digit UPI number').fill(second)
  await guest.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(guest.getByRole('alert')).toContainText('All seats are taken.')
  await accessible(guest, 'late payment')

  await page.goto(`/app/events/${event.id}/check`)
  await add(page, [credit(day, first, 'Vikram Das'), credit(day, second, 'Tanvi Shah'), later()])
  await page.getByRole('button', { name: 'Confirm all 2' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Not confirmed: Tanvi Shah. No seats are left for Entry.')
  expect((await listOf(page, event)).registrations.map((r) => [r.name, r.state])).toEqual([['Tanvi Shah', 'checking'], ['Vikram Das', 'confirmed']])
  expect(problems).toEqual([])
})

test('people who never answer can be cancelled together, a day after they were asked', async ({ page }) => {
  const problems = watch(page)
  const event = await quickEvent(page)
  await registerFast(page, event, 'Imran Khan', refOn(day))
  await registerFast(page, event, 'Sana Hegde', refOn(day))
  const good = refOn(day)
  await registerFast(page, event, 'Kabir Nair', good)
  await page.goto(`/app/events/${event.id}/check`)
  const list = [credit(day, good, 'Kabir Nair'), later()]
  await add(page, list)
  const missing = page.getByRole('region', { name: 'Not in the statement' })
  await missing.getByRole('button', { name: 'Ask all 2 to fix it' }).click()
  await expect(page.getByText('2 people see on their page what to correct')).toBeVisible()
  await expect(missing.getByRole('button', { name: /Cancel/ })).toHaveCount(0)
  await sql(page, `update registrations set problem_at = now() - interval '30 hours' where event_id = $1`, [event.id])
  await page.reload()
  await add(page, list)
  await expect(row(missing, 'Imran Khan')).toContainText('Asked on')
  await missing.getByRole('button', { name: 'Cancel 2 who did not answer' }).click()
  expect((await listOf(page, event)).registrations.filter((r) => r.state === 'cancelled')).toHaveLength(0)
  await missing.getByRole('button', { name: 'Yes, cancel 2 people' }).click()
  await expect(page.getByText('2 people cancelled.')).toBeVisible()
  await expect(missing).toHaveCount(0)
  expect(problems).toEqual([])
})

test('after a new UPI ID, payments to the old one are not called missing', async ({ page }) => {
  const problems = watch(page)
  const event = await quickEvent(page)
  await registerFast(page, event, 'Pooja Bose', refOn(day))
  const change = { ...event, upiId: 'dance.club@okbank', password: 'correct horse battery', tickets: event.tickets.map(({ id, name, pricePaise, seats }) => ({ id, name, pricePaise, seats })) }
  expect((await page.request.put(`/api/my/events/${event.id}`, { data: change })).ok()).toBe(true)
  await page.goto(`/app/events/${event.id}/check`)
  await expect(page.getByText(/went to asha\.rao@okbank, so add the statement of that account too/)).toBeVisible()
  await add(page, [credit(addDays(today, -8), refOn(addDays(today, -8)), 'Someone Else'), later()])
  await expect(page.getByRole('region', { name: 'Another statement needed' })).toContainText('looks like it went to asha.rao@okbank')
  await page.getByLabel('I added the statement of asha.rao@okbank too').check()
  await expect(page.getByRole('region', { name: 'Not in the statement' })).toContainText('Pooja Bose')
  expect(problems).toEqual([])
})

test('a ticket that sells out while someone fills in the form is not turned into a free one', async ({ page, browser }) => {
  const event = await quickEvent(page, { tickets: [{ name: 'Front row', pricePaise: 30_000, seats: 1 }, { name: 'Balcony', pricePaise: 10_000, seats: 50 }] })
  const guest = await phone(browser, `/e/${event.slug}`)
  await guest.getByLabel('Name', { exact: true }).fill('Late Person')
  await guest.getByLabel('WhatsApp number').fill('98765 01239')
  await guest.getByLabel('Email').fill('late@example.com')
  await registerFast(page, event, 'Quick Person', refOn(day))
  await guest.getByRole('button', { name: 'Register, then pay ₹300' }).click()
  await expect(guest.getByRole('alert')).toContainText('Front row is sold out.')
  await expect(guest.getByRole('button', { name: 'Front row is sold out' })).toBeDisabled()
  await accessible(guest, 'sold out while typing')
  await guest.getByText('Balcony').click()
  await guest.getByRole('button', { name: 'Register, then pay ₹100' }).click()
  await expect(guest.getByRole('heading', { name: 'Pay ₹100' })).toBeVisible()
})

test('a lost answer at the gate does not turn a paid ticket into a used one', async ({ page }) => {
  const event = await quickEvent(page, { upiId: '', payeeName: '', tickets: [{ name: 'Free pass', pricePaise: 0, seats: null }] })
  await registerFast(page, event, 'Joel Dsouza')
  let calls = 0
  await page.route('**/enter', async (route) => {
    if (calls++) return route.continue()
    await route.fetch()
    await route.abort()
  })
  await page.goto(`/gate/${event.gateToken}`)
  await page.getByRole('searchbox').fill('joel')
  await page.getByRole('button', { name: 'Let in' }).click()
  await expect(page.getByRole('heading', { name: 'Try again' })).toBeVisible()
  await page.getByRole('button', { name: 'Scan the next one' }).click()
  await page.getByRole('button', { name: 'Let in' }).click()
  await expect(page.getByRole('heading', { name: 'Come in' })).toBeVisible()
  await expect(page.getByText('1 of 1 inside')).toBeVisible()
  expect(calls).toBe(2)
})

test('an undelivered ticket can be sent again, and a closed event says why it stays closed', async ({ page }) => {
  const event = await quickEvent(page)
  await registerFast(page, event, 'Nandini Rao', refOn(day))
  const { registrations } = await listOf(page, event)
  await page.request.post(`/api/my/events/${event.id}/confirm`, { data: { how: 'manual', items: [{ id: registrations[0]!.id, payments: [], paidPaise: null, paidOn: null }] } })
  let mail: 'failed' | 'queued' = 'failed'
  await page.route('**/api/app', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), mail: true } }))
  await page.route(`**/api/my/events/${event.id}/registrations`, async (route) => {
    const list = (await (await route.fetch()).json()) as RegistrationList
    await route.fulfill({ json: { ...list, registrations: list.registrations.map((one) => ({ ...one, mail })) } })
  })
  await page.route(`**/api/my/events/${event.id}/tickets`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ ids: [registrations[0]!.id] })
    mail = 'queued'
    await route.fulfill({ json: { mailed: 1 } })
  })
  await page.goto(`/app/events/${event.id}`)
  await expect(page.getByText('1 ticket could not be delivered by email.')).toBeVisible()
  await page.getByRole('button', { name: /Nandini Rao/ }).click()
  await expect(page.getByText('Not delivered. Check the address.')).toBeVisible()
  await accessible(page, 'undelivered ticket')
  await page.getByRole('button', { name: 'Send the ticket again' }).click()
  await expect(page.getByText('Waiting to be sent')).toBeVisible()
  await page.getByRole('button', { name: 'Close', exact: true }).click()

  await sql(page, `update events set closes_at = now() - interval '1 hour' where id = $1`, [event.id])
  await page.reload()
  await expect(page.getByText('Closed', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('button', { name: 'Open registration again' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('The closing time of this event has passed.')
})

test('the operator can stop an organiser whose page was reported', async ({ page, browser }) => {
  const title = `Fake fest ${Date.now()}`
  const event = await quickEvent(page, { title })
  const other = await anotherEvent(page, { title: `${title} again` })
  await page.request.post(`/api/events/${event.slug}/report`, { data: { reason: 'They took my money', contact: '' } })
  await page.request.delete(`/api/my/events/${event.id}`)
  const boss = await (await browser.newContext()).newPage()
  await boss.request.post('/api/auth/login', { data: { email: 'operator@example.com', password: 'demo password' } })
  await boss.goto('/operator')
  const report = boss.getByRole('listitem').filter({ hasText: title })
  await expect(report).toContainText('Event deleted')
  await accessible(boss, 'operator')
  await report.getByRole('button', { name: 'Block the organiser' }).click()
  await report.getByRole('button', { name: 'Yes, take down all their events' }).click()
  await expect(report).toContainText('Organiser blocked')
  await page.goto(`/e/${other.slug}`)
  await expect(page.getByRole('heading', { name: 'Taken down' })).toBeVisible()
  await report.getByRole('button', { name: 'Unblock the organiser' }).click()
  await expect(report.getByRole('button', { name: 'Block the organiser' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: `${title} again` })).toBeVisible()
})

const FIRST = ['Aarav', 'Diya', 'Kabir', 'Meera', 'Rohan', 'Sneha', 'Vikram', 'Ananya', 'Farhan', 'Pooja', 'Nikhil', 'Tara', 'Imran', 'Kavya', 'Arjun', 'Ishita', 'Lakshmi', 'Joel', 'Sana', 'Harsh', 'Nandini', 'Yusuf', 'Gauri', 'Manish', 'Ritu', 'Suresh', 'Bhavna', 'Chetan', 'Leela', 'Omkar']
const LAST = ['Kulkarni', 'Reddy', 'Khan', 'Iyer', 'Patil', 'Das', 'Sharma', 'Hegde', 'Nair', 'Singh', 'Desai', 'Bose', 'Mathew', 'Gowda', 'Joshi', 'Rao', 'Pillai', 'Mehta', 'Verma', 'Dutta', 'Shetty', 'Bhat', 'Kaur', 'Fernandes', 'Mishra', 'Jain', 'Thomas', 'Naidu', 'Yadav', 'Chawla', 'Ghosh', 'Saxena', 'Menon', 'Prasad', 'Tiwari', 'Kamat', 'Sethi', 'Arora', 'Banerjee', 'Dalvi']

test('1,200 people are confirmed with one click, also when the connection breaks in the middle', async ({ page }) => {
  const event = await quickEvent(page)
  const people = Array.from({ length: 1200 }, (_, i) => ({
    name: `${FIRST[i % 30]} ${LAST[Math.floor(i / 30)]}`, ref: `${refOn(day).slice(0, 4)}${String((i * 83_331) % 100_000_000).padStart(8, '0')}`,
  }))
  await page.goto(`/app/events/${event.id}`)
  await sql(page, 'update events set pass_at = now() where id = $1', [event.id])
  await sql(
    page,
    `with given as (select * from unnest($3::text[], $4::text[]) with ordinality as x(name, ref, n)),
     added as (
       insert into registrations (event_id, ticket_id, client_key, code, token, gate_code, name, email, phone, amount_paise, state, claimed_at)
       select $1::bigint, $2::bigint, 'bulk-key-' || n, 'B' || $1::bigint || '-' || n, 'bulk-token-' || $1::bigint || '-' || n, 'BULK-' || $1::bigint || '-' || n, name,
         'bulk' || n || '@example.com', '9876501234', 30000, 'checking', now() from given returning id, client_key
     )
     insert into payments (registration_id, ref) select added.id, given.ref from added join given on added.client_key = 'bulk-key-' || given.n`,
    [event.id, event.tickets[0]!.id, people.map(({ name }) => name), people.map(({ ref }) => ref)],
  )
  const sizes: number[] = []
  await page.route(`**/api/my/events/${event.id}/confirm`, async (route) => {
    sizes.push(route.request().postDataJSON().items.length)
    if (sizes.length === 2) return route.abort()
    return route.continue()
  })
  await page.goto(`/app/events/${event.id}/check`)
  const list = withBalance([...people.map(({ name, ref }) => credit(day, ref, name)), later()])
  await page.locator('input[type=file]').setInputFiles({ name: 'statement.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from(SHEET_LAYOUTS[0]!.make(list)) })
  await expect(page.getByRole('heading', { name: '1200 of 1200 really paid' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm all 1200' }).click()
  await expect(page.getByText('1000 people confirmed.')).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('No connection.')
  await page.getByRole('button', { name: 'Confirm all 200' }).click()
  await expect(page.getByText('200 people confirmed.')).toBeVisible()
  expect(sizes).toEqual([1000, 200, 200])
  expect((await listOf(page, event)).registrations.filter((one) => one.state === 'confirmed')).toHaveLength(1200)
})

test('whoever did not pay in time is not asked for money after registration closed', async ({ page, browser }) => {
  const event = await quickEvent(page)
  const guest = await phone(browser, `/r/${await registerFast(page, event, 'Slow Person')}`)
  await expect(guest.getByRole('heading', { name: 'Pay ₹300' })).toBeVisible()
  await sql(guest, `update registrations set created_at = now() - interval '61 minutes' where event_id = $1`, [event.id])
  await page.request.post(`/api/my/events/${event.id}/status`, { data: { status: 'closed' } })
  await guest.reload()
  await expect(guest.getByRole('heading', { name: 'Registration is closed' })).toBeVisible()
  await expect(guest.getByRole('alert')).toContainText('Do not pay now.')
  await expect(guest.getByText('asha.rao@okbank')).toHaveCount(0)
  await accessible(guest, 'closed before paying')
  await giveNumber(guest, refOn(day))
})

test('after a login has run out, the way back leads to the same page', async ({ page }) => {
  const event = await quickEvent(page)
  await page.goto(`/app/events/${event.id}`)
  await page.getByRole('link', { name: 'Edit' }).waitFor()
  await page.context().clearCookies()
  await page.getByRole('link', { name: 'Edit' }).click()
  await expect(page.getByRole('heading', { name: 'Log in again' })).toBeVisible()
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).toHaveURL(`/login?next=${encodeURIComponent(`/app/events/${event.id}/edit`)}`)
})
