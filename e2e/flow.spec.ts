import { expect, test, type Locator } from '@playwright/test'
import jsQR from 'jsqr'
import { addDays } from '../shared/engine/dates.ts'
import { groupDigits } from '../shared/engine/refs.ts'
import { hdfc } from '../test/engine/layouts.ts'
import { SHEET_LAYOUTS } from '../test/engine/sheets.ts'
import { cameraShowing, createEvent, credit, giveNumber, listOf, phone, record, refOn, registerFast, registerOnPhone, signup, today, watch, withBalance } from './helpers.ts'

const yesterday = addDays(today, -1)
const earlier = addDays(today, -4)
const pdf = (buffer: Uint8Array) => ({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from(buffer) })
const row = (list: Locator, name: string) => list.getByRole('listitem').filter({ has: list.page().getByText(name, { exact: true }) })

async function readQr(qr: Locator) {
  const { pixels, side } = await qr.evaluate(async (svg) => {
    const copy = svg.cloneNode(true) as SVGElement
    copy.setAttribute('width', '400')
    copy.setAttribute('height', '400')
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    const image = new Image()
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(copy.outerHTML)}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 440
    const pen = canvas.getContext('2d')!
    pen.fillStyle = '#fff'
    pen.fillRect(0, 0, 440, 440)
    pen.drawImage(image, 20, 20, 400, 400)
    return { pixels: [...pen.getImageData(0, 0, 440, 440).data], side: 440 }
  })
  return jsQR(Uint8ClampedArray.from(pixels), side, side)?.data
}

test('a fee that arrived becomes a ticket, and the gate lets it in once', async ({ page, browser, playwright, baseURL }) => {
  const problems = watch(page)
  await signup(page)
  const event = await createEvent(page, 'Robowars finals')

  const ref = refOn(yesterday)
  const meera = await registerOnPhone(browser, event, 'Meera Iyer')
  const phoneProblems = watch(meera)
  expect(await readQr(meera.getByRole('img', { name: /UPI QR code/ }))).toMatch(/^upi:\/\/pay\?pa=asha\.rao@okbank&pn=Asha%20Rao&am=300\.00&cu=INR&tn=PP[A-Z0-9]{6}$/)
  await meera.getByLabel('12-digit UPI number').fill('T2612201104559873210446')
  await meera.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(meera.getByRole('alert')).toContainText('PhonePe')
  await giveNumber(meera, groupDigits(ref))
  await registerFast(page, event, 'Vikram Das', refOn(earlier))

  const sent = record(page)
  await page.reload()
  await page.getByRole('link', { name: 'Check 2 payments' }).click()
  const privateRef = refOn(earlier)
  const statement = withBalance([
    credit(yesterday, ref, 'Meera Iyer'), credit(earlier, privateRef, 'Private Grandmother', 777_700),
    { ...credit(earlier, refOn(earlier), 'City Skin Clinic', 65_000), side: 'debit' },
  ])
  await page.locator('input[type=file]').setInputFiles(pdf(await hdfc(statement, { password: 'ASHA1990' })))
  await page.getByLabel('Statement password').fill('wrong')
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(/password/i)
  await page.getByLabel('Statement password').fill('ASHA1990')
  await page.getByRole('button', { name: 'Open', exact: true }).click()

  await expect(page.getByRole('heading', { name: '1 of 2 really paid' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Not in the statement' })).toContainText('Vikram Das')
  await page.getByRole('button', { name: 'Confirm this person' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()

  const writes = sent.filter((one) => one.method !== 'GET')
  expect(writes.map((one) => new URL(one.url).pathname.split('/').pop()).sort()).toEqual(['checks', 'confirm'])
  expect(writes.find((one) => one.url.endsWith('/confirm'))!.body).toContain(ref)
  for (const { url, body } of sent) {
    expect(new URL(url).origin).toBe(new URL(baseURL!).origin)
    for (const secret of ['%PDF', 'ASHA1990', privateRef, 'GRANDMOTHER', 'Grandmother', '7777', 'CLINIC', 'Clinic']) expect(url + body).not.toContain(secret)
  }

  await meera.reload()
  await expect(meera.getByRole('article', { name: 'Your ticket' })).toContainText('Meera Iyer')
  const code = await readQr(meera.getByRole('img', { name: 'Entry QR code' }))
  expect(code).toMatch(/^PAKKA-[A-Z0-9]{16}$/)

  const camera = await playwright.chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${await cameraShowing(code!)}`],
  })
  try {
    const gate = await (await camera.newContext({ baseURL })).newPage()
    const gateProblems = watch(gate)
    await gate.goto(`/gate/${event.gateToken}`)
    await expect(gate.getByRole('heading', { name: 'Come in' })).toBeVisible()
    await expect(gate.getByRole('alert')).toContainText('Meera Iyer')
    await expect(gate.getByText('1 of 1 inside')).toBeVisible()
    await expect(gate.getByText('This ticket was just scanned.')).toBeVisible()
    await expect(gate.getByRole('heading', { name: 'Already used' })).toHaveCount(0)

    const second = await (await camera.newContext({ baseURL })).newPage()
    await second.goto(`/gate/${event.gateToken}`)
    await expect(second.getByRole('heading', { name: 'Already used' })).toBeVisible()
    expect(gateProblems).toEqual([])
  } finally {
    await camera.close()
  }
  expect(problems).toEqual([])
  expect(phoneProblems.filter((one) => !one.includes('400'))).toEqual([])
})

test('typos, short payments and shared numbers are sorted out with the people', async ({ page, browser }) => {
  const problems = watch(page)
  await signup(page)
  const event = await createEvent(page, 'Hack night')
  const [ananya, rohan, sneha, harini] = [refOn(earlier), refOn(earlier), refOn(yesterday), refOn(earlier)]
  const swapped = `${ananya.slice(0, 5)}${(Number(ananya[5]) + 1) % 10}${ananya.slice(6)}`
  await registerFast(page, event, 'Ananya Joshi', swapped)
  await registerFast(page, event, 'Rohan Singh', rohan)
  const amanToken = await registerFast(page, event, 'Aman Verma', rohan)
  const snehaToken = await registerFast(page, event, 'Sneha Patil', sneha)
  await registerFast(page, event, 'Tanvi Shah')

  await page.reload()
  await page.getByRole('link', { name: 'Check 4 payments' }).click()
  await page.locator('input[type=file]').setInputFiles(pdf(await hdfc(withBalance([
    credit(earlier, ananya, 'Ananya Joshi'), credit(earlier, rohan, 'Rohan Singh'), credit(yesterday, sneha, 'Sneha Patil', 3_000), credit(earlier, harini, 'Harini S'),
  ]))))
  const likely = page.getByRole('region', { name: 'Probably paid' })
  await expect(likely).toContainText(`They typed ${groupDigits(swapped)}, your statement has ${groupDigits(ananya)}`)
  await expect(page.getByRole('region', { name: 'Payments nobody claimed' })).toContainText('HARINI S')
  await likely.getByRole('button', { name: 'Yes, confirm' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()

  const twice = page.getByRole('region', { name: 'Number used twice' })
  await expect(row(twice, 'Rohan Singh')).toContainText('The name fits this person')
  await twice.getByRole('button', { name: 'Ask the other one to fix it' }).click()
  await expect(row(twice, 'Aman Verma')).toContainText('Already asked')
  await expect(row(twice, 'Rohan Singh')).not.toContainText('Already asked')
  await row(twice, 'Rohan Singh').getByRole('button', { name: 'Confirm this one' }).click()
  await expect(row(twice, 'Rohan Singh')).toHaveCount(0)
  await page.getByRole('region', { name: 'Paid less' }).getByRole('button', { name: 'Ask them to fix it' }).click()
  await expect(page.getByRole('region', { name: 'Paid less' })).toContainText('Already asked')

  const sneaky = await phone(browser, `/r/${amanToken}`)
  await expect(sneaky.getByRole('alert')).toContainText('Someone else gave the same payment number')
  await sneaky.getByRole('button', { name: /^Remove/ }).click()
  const own = refOn(yesterday)
  await giveNumber(sneaky, own)
  const short = await phone(browser, `/r/${snehaToken}`)
  await expect(short.getByRole('alert')).toContainText('₹30 arrived, but the price is ₹300')
  await short.getByText('Pay the rest', { exact: true }).click()
  await expect(short.getByText('₹270', { exact: true })).toBeVisible()
  const rest = refOn(yesterday)
  await giveNumber(short, rest)

  await page.reload()
  await page.locator('input[type=file]').setInputFiles(pdf(await hdfc(withBalance([
    credit(earlier, ananya, 'Ananya Joshi'), credit(earlier, rohan, 'Rohan Singh'), credit(yesterday, sneha, 'Sneha Patil', 3_000), credit(yesterday, rest, 'Sneha Patil', 27_000),
    credit(yesterday, own, 'Aman Verma'),
  ]))))
  await expect(page.getByRole('heading', { name: '2 of 2 really paid' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm all 2' }).click()
  await expect(page.getByText('2 people confirmed.')).toBeVisible()
  const { registrations } = await listOf(page, event)
  expect(registrations.map((r) => [r.name, r.state])).toEqual([
    ['Ananya Joshi', 'confirmed'], ['Rohan Singh', 'confirmed'], ['Aman Verma', 'confirmed'], ['Sneha Patil', 'confirmed'], ['Tanvi Shah', 'unpaid'],
  ])
  expect(problems).toEqual([])
})

test('another name, a wrong statement and a cancelled person need a decision', async ({ page }) => {
  const problems = watch(page)
  await signup(page)
  const event = await createEvent(page, 'Quiz night')
  const [asha, dev, imran] = [refOn(earlier), refOn(earlier), refOn(earlier)]
  await registerFast(page, event, 'Asha Kulkarni', asha)
  await registerFast(page, event, 'Dev Mathew', dev)
  await registerFast(page, event, 'Imran Khan', imran)
  await page.reload()
  await page.getByRole('link', { name: 'Check 3 payments' }).click()
  const file = page.locator('input[type=file]')

  await file.setInputFiles(pdf(await hdfc(withBalance([credit(earlier, refOn(earlier), 'Old Flatmate'), credit(yesterday, refOn(yesterday), 'Room Rent')]))))
  await expect(page.getByRole('alert')).toContainText('None of these numbers is in this statement')
  await page.getByRole('button', { name: /^Remove/ }).click()

  const list = withBalance([credit(earlier, asha, 'Asha Kulkarni'), credit(earlier, dev, 'Prakash Jadhav'), credit(earlier, imran, 'Imran Khan')])
  await file.setInputFiles(pdf(await hdfc(list)))
  const paid = page.getByRole('region', { name: 'Paid', exact: true })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(paid.getByRole('listitem').first()).toContainText('Dev Mathew')
  await expect(row(paid, 'Dev Mathew')).toContainText('from PRAKASH JADHAV. The name does not fit.')
  await expect(row(paid, 'Dev Mathew').getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/919876501234\?text=.*Whose%20account/)
  await paid.getByRole('button', { name: 'Confirm 2, leave 1' }).click()
  await expect(page.getByText('2 people confirmed.')).toBeVisible()
  await paid.getByRole('button', { name: 'Confirm this person' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()

  const devId = (await listOf(page, event)).registrations.find((one) => one.name === 'Dev Mathew')!.id
  await page.request.post(`/api/my/events/${event.id}/change`, { data: { action: 'cancel', ids: [devId] } })
  await registerFast(page, event, 'Tanvi Shah', dev)
  await page.reload()
  await file.setInputFiles(pdf(await hdfc(list)))
  const twice = page.getByRole('region', { name: 'Number used twice' })
  await expect(row(twice, 'Tanvi Shah')).toContainText('It was already used for Dev Mathew, whose registration was cancelled.')
  expect(problems).toEqual([])
})

test('the free checker reads a Google Form and a bank file without sending anything', async ({ page, baseURL }) => {
  const problems = watch(page)
  const sent = record(page)
  await page.goto('/check')
  const [paid, wrong] = [refOn(earlier), refOn(earlier)]
  const form = [
    'Timestamp,Your full name,WhatsApp number,UPI Transaction ID (12 digits)',
    `27/12/2026 10:00:01,Kavya Gowda,9876512345,${paid}`, `27/12/2026 10:04:11,Dev Mathew,9876512346,UTR: ${wrong}`, '27/12/2026 10:05:00,Ishita Bose,9876512347,done',
  ].join('\n')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'answers.csv', mimeType: 'text/csv', buffer: Buffer.from(form) })
  await expect(page.getByText('answers.csv')).toBeVisible()
  await expect(page.getByLabel('Payment number')).toHaveValue('3')
  await page.getByLabel('Fee per person').fill('300')
  const xls = SHEET_LAYOUTS.find((layout) => layout.name.startsWith('HDFC .xls'))!.make(withBalance([credit(earlier, paid, 'Kavya Gowda'), credit(yesterday, refOn(yesterday), 'Someone Private')]))
  await page.locator('input[type=file]').last().setInputFiles({ name: 'statement.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from(xls) })
  await expect(page.getByRole('heading', { name: '1 of 3 really paid' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Not in the statement' })).toContainText('Dev Mathew')
  await expect(page.getByRole('region', { name: 'No usable number' })).toContainText('“done” is not a payment number')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download the result (CSV)' }).click()])
  expect(download.suggestedFilename()).toBe('who-paid.csv')

  for (const { url, method, body } of sent) {
    expect(method).toBe('GET')
    expect(body).toBe('')
    expect(new URL(url).origin).toBe(new URL(baseURL!).origin)
    expect(new URL(url).search).toBe('')
  }
  expect(problems).toEqual([])
})

test('the 51st confirmation needs a pass, and the operator can verify it', async ({ page, browser, baseURL }) => {
  const problems = watch(page)
  await page.goto('/login')
  await page.getByLabel('Email').fill('demo@example.com')
  await page.getByLabel('Password').fill('demo password')
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.getByRole('link', { name: /Robowars 2027/ }).click()
  await page.getByRole('link', { name: 'Check 61 payments' }).click()
  await page.locator('input[type=file]').setInputFiles(`.demo/${new URL(baseURL!).port}/statement.pdf`)
  await expect(page.getByRole('heading', { name: '51 of 61 really paid' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm all 51' }).click()
  await expect(page.getByText('50 people confirmed.')).toBeVisible()
  const offer = page.getByRole('region', { name: 'Event pass' })
  await expect(offer).toContainText('1 more person is ready to confirm')
  const ref = refOn(today)
  await offer.getByLabel('12-digit UPI number of your payment').fill(ref)
  await offer.getByRole('button', { name: 'Unlock this event' }).click()
  await page.getByRole('button', { name: 'Confirm this person' }).click()
  await expect(page.getByText('1 person confirmed.')).toBeVisible()
  expect(problems).toEqual([])

  const boss = await (await browser.newContext()).newPage()
  await boss.goto('/operator')
  await boss.getByLabel('Email').fill('operator@example.com')
  await boss.getByLabel('Password').fill('demo password')
  await boss.getByRole('button', { name: 'Log in' }).click()
  await expect(boss.getByRole('heading', { name: 'Operator' })).toBeVisible()
  const purchase = boss.getByRole('listitem').filter({ hasText: groupDigits(ref) })
  await expect(purchase).toContainText('IIIT Robotics Club')
  await purchase.getByRole('button', { name: 'Verify' }).click()
  await expect(purchase.getByText('To verify')).toHaveCount(0)
})
