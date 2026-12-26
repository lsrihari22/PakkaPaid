import { expect, test } from '@playwright/test'
import { addDays } from '../shared/engine/dates.ts'
import { hdfc } from '../test/engine/layouts.ts'
import { SHEET_LAYOUTS } from '../test/engine/sheets.ts'
import { createEvent, credit, giveNumber, refOn, registerFast, signup, today, watch, withBalance } from './helpers.ts'

const day = addDays(today, -3)
const later = credit(addDays(today, -1), refOn(day), 'Someone Else')

test('an organiser on an iPhone creates an event and checks a locked PDF', async ({ page }) => {
  const problems = watch(page)
  await signup(page)
  const event = await createEvent(page, 'Open mic')
  const ref = refOn(day)
  await page.goto(`/e/${event.slug}`)
  await page.getByLabel('Name', { exact: true }).fill('Kavya Gowda')
  await page.getByLabel('WhatsApp number').fill('98765 01234')
  await page.getByLabel('Email').fill('kavya@example.com')
  await page.getByRole('button', { name: 'Register, then pay ₹300' }).click()
  await expect(page.getByRole('heading', { name: 'Pay ₹300' })).toBeVisible()
  await giveNumber(page, ref)
  const ticket = page.url()
  await registerFast(page, event, 'Vikram Das', refOn(day))

  await page.goto(`/app/events/${event.id}/check`)
  const file = await hdfc(withBalance([credit(day, ref, 'Kavya Gowda'), later]), { password: 'KAVY1234' })
  await page.locator('input[type=file]').setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from(file) })
  await page.getByLabel('Statement password').fill('KAVY1234')
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.getByRole('heading', { name: '1 of 2 really paid' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm this person' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
  await page.goto(ticket)
  await expect(page.getByRole('img', { name: 'Entry QR code' })).toBeVisible()
  expect(problems).toEqual([])
})

test('the free checker works on an iPhone with an Excel statement', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/check')
  const ref = refOn(day)
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'answers.csv', mimeType: 'text/csv', buffer: Buffer.from(`Timestamp,Name,UTR number,Amount\n26/12/2026 10:00:01,Kavya Gowda,${ref},₹300\n26/12/2026 10:04:11,Dev Mathew,${refOn(day)},₹300`),
  })
  for (const layout of SHEET_LAYOUTS.filter((one) => /\.xls|xlsx/i.test(one.name)).slice(0, 2)) {
    await page.locator('input[type=file]').last().setInputFiles({ name: 'statement.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from(layout.make(withBalance([credit(day, ref, 'Kavya Gowda'), later]))) })
    await expect(page.getByRole('heading', { name: '1 of 2 really paid' })).toBeVisible()
    await page.getByRole('button', { name: /^Remove/ }).click()
  }
  expect(problems).toEqual([])
})
