import { expect, test, type Page } from '@playwright/test'
import { addDays } from '../shared/engine/dates.ts'
import { hdfc } from '../test/engine/layouts.ts'
import { accessible, credit, listOf, phone, quickEvent, refOn, registerFast, sql, today, watch, withBalance } from './helpers.ts'

const day = addDays(today, -3)
const later = () => credit(addDays(today, -1), refOn(addDays(today, -1)), 'Someone Else')
const add = async (page: Page, list: Parameters<typeof withBalance>[0]) =>
  page.locator('input[type=file]').setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await hdfc(withBalance(list))) })
const answer = async (guest: Page, ref: string) => {
  await guest.getByLabel('12-digit UPI number').fill(ref)
  await guest.getByRole('button', { name: 'Send', exact: true }).click()
}

test('somebody who answers while the check page is open is not cancelled', async ({ page, browser }) => {
  const problems = watch(page)
  const event = await quickEvent(page)
  const token = await registerFast(page, event, 'Imran Khan', refOn(day))
  await registerFast(page, event, 'Sana Hegde', refOn(day))
  const right = refOn(day)
  const { registrations } = await listOf(page, event)
  await page.request.post(`/api/my/events/${event.id}/problems`, { data: { items: registrations.map(({ id }) => ({ id, problem: 'missing', paidPaise: null })) } })
  await page.goto(`/app/events/${event.id}`)
  const guest = await phone(browser, `/r/${token}`)
  await expect(guest.getByRole('alert')).toContainText('After that your place can go to someone else.')
  await expect(guest.getByRole('alert')).toContainText('Ask the organiser: 9876543210')
  await accessible(guest, 'asked to correct')
  await sql(page, `update registrations set problem_at = now() - interval '30 hours' where event_id = $1`, [event.id])
  await page.goto(`/app/events/${event.id}/check`)
  await add(page, [credit(day, right, 'Farida Khan'), later()])
  await page.getByRole('button', { name: 'Cancel 2 who did not answer' }).click()
  await answer(guest, right)
  await expect(guest.getByRole('heading', { name: 'Your payment is being checked' })).toBeVisible()
  await page.getByRole('button', { name: 'Yes, cancel 2 people' }).click()
  await expect(page.getByText('1 person cancelled.')).toBeVisible()
  await expect(page.locator('.news').getByRole('alert')).toContainText('1 person answered in the meantime and was not cancelled.')
  await expect(page.getByRole('region', { name: 'Paid', exact: true })).toContainText('Imran Khan')
  expect(problems).toEqual([])
})

test('an honest payer whose number was copied can say whose account paid', async ({ page, browser }) => {
  const event = await quickEvent(page)
  const ref = refOn(day)
  const honest = await registerFast(page, event, 'Meera Iyer', ref)
  await registerFast(page, event, 'Aman Verma', ref)
  const list = [credit(day, ref, 'Prakash Jadhav'), later()]
  await page.goto(`/app/events/${event.id}/check`)
  await add(page, list)
  const twice = page.getByRole('region', { name: 'Number used twice' })
  await twice.getByRole('button', { name: 'Ask all 2 to fix it' }).click()
  await expect(page.getByText('2 people see on their page what to correct')).toBeVisible()
  await sql(page, `update registrations set problem_at = now() - interval '30 hours' where event_id = $1`, [event.id])
  await page.reload()
  await add(page, list)
  await expect(twice).toContainText('Asked on')
  await expect(twice.getByRole('button', { name: /^Cancel/ })).toHaveCount(0)

  const guest = await phone(browser, `/r/${honest}`)
  await expect(guest.getByRole('alert')).toContainText('send the number again and write whose account paid')
  await guest.getByLabel(/Name on the paying account/).fill('Prakash Jadhav')
  await answer(guest, ref)
  await expect(guest.getByRole('heading', { name: 'Your payment is being checked' })).toBeVisible()
  await page.reload()
  await add(page, list)
  await expect(twice.getByRole('listitem').filter({ hasText: 'Meera Iyer' }).first()).toContainText('The name fits this person')
})

test('a second payment of a confirmed friend can be confirmed after a warning', async ({ page }) => {
  const event = await quickEvent(page)
  const [own, second] = [refOn(day), refOn(day)]
  const token = await registerFast(page, event, 'Rohan Singh', own)
  await page.request.post(`/api/registrations/${token}/payments`, { data: { ref: second } })
  const list = [credit(day, own, 'Rohan Singh'), credit(day, second, 'Rohan Singh'), later()]
  await page.goto(`/app/events/${event.id}/check`)
  await add(page, list)
  await page.getByRole('button', { name: 'Confirm this person' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
  await registerFast(page, event, 'Tara Bose', second)
  await page.reload()
  await add(page, list)
  const paid = page.getByRole('region', { name: 'Paid', exact: true })
  await paid.getByRole('button', { name: /^Confirm/ }).first().click()
  await expect(page.locator('.news').getByRole('alert')).toContainText('already used for Rohan Singh')
  await expect(paid.getByRole('button', { name: 'Confirm this person' })).toHaveCount(0)
  await paid.getByRole('button', { name: 'Confirm anyway' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
})

test('one unreadable line does not confirm two people', async ({ page }) => {
  const event = await quickEvent(page)
  const [ref, good] = [refOn(day), refOn(day)]
  await registerFast(page, event, 'Aman Verma', ref)
  await registerFast(page, event, 'Priya Sharma', ref)
  await registerFast(page, event, 'Dev Mathew', good)
  const d = (n: number) => addDays(today, -n).split('-').reverse().join('/')
  const csv = [
    'Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance', `${d(6)},UPI-SOMEBODY-${refOn(addDays(today, -6))}-UPI,,300.00,1300.00`, `${d(3)},UPI-PRIYA SHARMA-${ref}-UPI,,##,##`,
    `${d(3)},UPI-DEV MATHEW-${good}-UPI,,300.00,1900.00`, `${d(1)},UPI-SOMEONE-${refOn(addDays(today, -1))}-UPI,,300.00,2200.00`,
  ].join('\n')
  await page.goto(`/app/events/${event.id}/check`)
  await page.locator('input[type=file]').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  const unread = page.getByRole('region', { name: 'Line not readable' })
  await expect(unread).toContainText('Priya Sharma gave the same number, so check that the money covers everyone.')
  const byHand = async () => {
    await unread.getByRole('button', { name: 'Confirm by hand' }).first().click()
    await unread.getByRole('button', { name: 'Yes, I got ₹300' }).click()
  }
  await byHand()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
  await byHand()
  await expect(page.locator('.news').getByRole('alert')).toContainText('Not confirmed: Priya Sharma. The payment was already used for Aman Verma.')
  await expect(unread.getByRole('button', { name: 'Confirm anyway' })).toBeVisible()
  expect((await listOf(page, event)).registrations.map((r) => r.state)).toEqual(['confirmed', 'checking', 'checking'])
})

test('correcting a typo keeps the seat and does not ask for money again', async ({ page, browser }) => {
  const event = await quickEvent(page, { tickets: [{ name: 'Entry', pricePaise: 30_000, seats: 2 }] })
  const token = await registerFast(page, event, 'Tanvi Shah', refOn(day))
  const slow = await registerFast(page, event, 'Slow Person')
  await page.goto(`/app/events/${event.id}`)
  await sql(page, `update registrations set created_at = now() - interval '5 hours' where event_id = $1`, [event.id])
  const guest = await phone(browser, `/r/${token}`)
  await guest.getByRole('button', { name: /^Remove/ }).click()
  await expect(guest.getByRole('heading', { name: 'Enter the right payment number' })).toBeVisible()
  await expect(guest.getByText('Already paid? Do not pay again.')).toBeVisible()
  await expect(guest.getByText(/Your seat is kept until/)).toBeVisible()
  await accessible(guest, 'correcting a number')
  await answer(guest, refOn(day))
  await expect(guest.getByRole('heading', { name: 'Your payment is being checked' })).toBeVisible()
  await guest.goto(`/r/${slow}`)
  await expect(guest.getByText('Your seat is no longer reserved.')).toBeVisible()
  await accessible(guest, 'seat no longer reserved')
})

test('a wrong year is refused next to the date', async ({ page }) => {
  const event = await quickEvent(page)
  await registerFast(page, event, 'Asha Rao', refOn(day))
  await page.goto(`/app/events/${event.id}/edit`)
  await page.getByLabel('Starts').fill(`${addDays(today, -340)}T19:00`)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('This date has already passed, and people have registered.').first()).toBeVisible()
  await expect(page.getByLabel('Starts')).toHaveAttribute('aria-invalid', 'true')
})

test('refusing a pass takes two clicks, and can be put right', async ({ page, browser }) => {
  const title = `Pass by mistake ${Date.now()}`
  const event = await quickEvent(page, { title })
  await page.request.post(`/api/my/events/${event.id}/pass`, { data: { ref: refOn(day) } })
  const boss = await (await browser.newContext()).newPage()
  await boss.request.post('/api/auth/login', { data: { email: 'operator@example.com', password: 'demo password' } })
  await boss.goto('/operator')
  const row = boss.getByRole('listitem').filter({ hasText: title })
  await row.getByRole('button', { name: 'Refuse' }).click()
  await expect(row).toContainText('To verify')
  await row.getByRole('button', { name: 'Yes, the money did not arrive' }).click()
  await expect(row).toContainText('Refused')
  await page.goto(`/app/events/${event.id}/check`)
  await expect(page.getByText(/for the event pass was not found/)).toBeVisible()
  await row.getByRole('button', { name: 'Verify' }).click()
  await expect(row).toContainText('Verified')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Check payments' })).toBeVisible()
  await expect(page.getByText(/for the event pass was not found/)).toHaveCount(0)
})

test('an organiser corrects a mistyped email', async ({ page }) => {
  await quickEvent(page)
  const email = `right-${Date.now()}@example.com`
  await page.route('**/api/app', async (route) => {
    const info = await (await route.fetch()).json()
    await route.fulfill({ json: { ...info, mail: true, me: { ...info.me, verified: false } } })
  })
  await page.goto('/app')
  await page.getByRole('link', { name: 'Correct it' }).click()
  await page.getByLabel('Correct email').fill(email)
  await page.getByLabel('Password for this account').fill('correct horse battery')
  await accessible(page, 'correcting the email')
  await page.getByRole('button', { name: 'Change it and send a link' }).click()
  await expect(page.getByText(`A new link is on its way to ${email}.`)).toBeVisible()
})
