import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import jsQR from 'jsqr'
import { SMTPServer } from 'smtp-server'
import request from 'supertest'
import { inflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { loadConfig } from '../../server/config.ts'
import { one, type Db } from '../../server/db.ts'
import { ticketEmail } from '../../server/emails.ts'
import { cleanUp } from '../../server/jobs.ts'
import { createSender, enqueue, smtpMailer } from '../../server/mail.ts'
import { qrPng } from '../../server/png.ts'
import { createTestDb, fakeMailer, liveEvent, organiser, registered, setup } from './helpers.ts'

let db: Db
let drop: () => Promise<void>
beforeAll(async () => ({ db, drop } = await createTestDb()))
afterAll(() => drop())

const message = { subject: 'Hi', text: 'text', html: '<p>html</p>' }

describe('email', () => {
  test('a failed email is tried again later, then given up', async () => {
    const { mailer, sent, failNext } = fakeMailer()
    const sender = createSender(db, loadConfig({}), mailer)
    await enqueue(db, { to: 'a@example.com' }, message)
    failNext(1)
    sender.kick()
    await sender.settled()
    expect(sent).toHaveLength(0)
    const row = await one<{ attempts: number; wait: number }>(db, `select attempts, extract(epoch from next_attempt_at - now())::int as wait from emails`)
    expect(row!.attempts).toBe(1)
    expect(row!.wait).toBeGreaterThan(50)
    await db.query('update emails set next_attempt_at = now()')
    sender.kick()
    await sender.settled()
    expect(sent).toHaveLength(1)
    expect(await one(db, 'select status, body_text from emails')).toEqual({ status: 'sent', body_text: '' })

    await enqueue(db, { to: 'b@example.com' }, message)
    for (let i = 0; i < 5; i++) {
      failNext(1)
      await db.query(`update emails set next_attempt_at = now() where status = 'queued'`)
      sender.kick()
      await sender.settled()
    }
    expect(await one(db, `select status, attempts from emails where recipient = 'b@example.com'`)).toEqual({ status: 'failed', attempts: 5 })
    await sender.stop()
  })

  test('two servers never send the same email twice, and the daily limit holds', async () => {
    await db.query('delete from emails')
    const { mailer, sent } = fakeMailer()
    const config = loadConfig({ MAIL_DAILY_LIMIT: '12' })
    const senders = [createSender(db, config, mailer), createSender(db, config, mailer)]
    for (let i = 0; i < 10; i++) await enqueue(db, { to: `p${i}@example.com` }, message)
    senders.forEach((s) => s.kick())
    await Promise.all(senders.map((s) => s.settled()))
    expect(new Set(sent.map((m) => m.to)).size).toBe(10)
    expect(sent).toHaveLength(10)
    for (let i = 10; i < 20; i++) await enqueue(db, { to: `p${i}@example.com` }, message)
    senders[0]!.kick()
    await senders[0]!.settled()
    expect(sent).toHaveLength(12)
    await Promise.all(senders.map((s) => s.stop()))
  })

  test('a real mail server receives the ticket with its QR picture', async () => {
    const mails: string[] = []
    const server = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData: (stream, _session, done) => {
      const parts: Buffer[] = []
      stream.on('data', (part: Buffer) => parts.push(part))
      stream.on('end', () => {
        mails.push(Buffer.concat(parts).toString())
        done()
      })
    } })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.server.address() as { port: number }
    const mailer = smtpMailer(loadConfig({ SMTP_URL: `smtp://127.0.0.1:${port}`, MAIL_FROM: 'PakkaPaid <tickets@pakkapaid.test>' }))
    const mail = ticketEmail({
      event: { title: 'Fest <b>2027</b>', starts_at: new Date('2027-02-10T04:30:00Z'), venue: 'Hall', contact: '9876543210' }, name: '<script>x</script>', ticket: 'Entry',
      quantity: 2, amountPaise: 100_000, code: 'PP7K3QXA', gateCode: 'PAKKA-7K3QXA7K3QXA7K3Q', url: 'https://x.test/r/abc',
    })
    expect(mail.html).not.toContain('<script>')
    expect(mail.text).toContain('₹1,000 received')
    expect(mail.text).toContain('10 Feb')
    await mailer.send({ from: { name: 'Fest\r\nBcc: evil@example.com', address: mailer.address }, to: 'rahul@example.com', ...mail, qr: qrPng(mail.qr!) })
    await new Promise<void>((resolve) => server.close(() => resolve()))
    expect(mails).toHaveLength(1)
    expect(mails[0]).toContain('Content-Id: <ticket>'.replace('Content-Id', /content-id/i.exec(mails[0]!)![0]))
    expect(mails[0]).not.toMatch(/^Bcc:/im)
  })

  test('the QR picture can be read back', () => {
    const png = qrPng('PAKKA-7K3QXA7K3QXA7K3Q')
    const width = png.readUInt32BE(16)
    const start = png.indexOf('IDAT') + 4
    const rows = inflateSync(png.subarray(start, start + png.readUInt32BE(start - 8)))
    const stride = Math.ceil(width / 8) + 1
    const rgba = new Uint8ClampedArray(width * width * 4)
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        const value = (rows[y * stride + 1 + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 255 : 0
        rgba.set([value, value, value, 255], (y * width + x) * 4)
      }
    }
    expect(jsQR(rgba, width, width)?.data).toBe('PAKKA-7K3QXA7K3QXA7K3Q')
  })

  test('old registrations are deleted 180 days after the event', async () => {
    const { app } = setup(db)
    const { agent } = await organiser(app, db)
    const [old, recent] = [await liveEvent(agent), await liveEvent(agent)]
    for (const event of [old, recent]) await registered(app, event, {}, undefined)
    await db.query(`update events set starts_at = now() - interval '181 days' where id = $1`, [old.id])
    await cleanUp(db)
    const left = await db.query('select event_id from registrations')
    expect(left.rows).toEqual([{ event_id: recent.id }])
  })
})

describe('pages', () => {
  test('links show the event in WhatsApp, and cannot break out of the page', async () => {
    const webDir = mkdtempSync(path.join(os.tmpdir(), 'pakkapaid-'))
    writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><head><title>x</title><meta name="description" content="x"></head><body><div id="root"></div></body></html>')
    writeFileSync(path.join(webDir, 'icon.svg'), '<svg/>')
    const { app } = setup(db, { webDir })
    const { agent } = await organiser(app, db)
    const event = await liveEvent(agent, { title: 'Fest"><script>alert(1)</script> $& $1', description: 'Fun & games' })
    const page = await request(app).get(`/e/${event.slug}`).expect(200)
    expect(page.text).not.toContain('<script>alert')
    expect(page.text).toContain('<meta property="og:title" content="Fest&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; $&amp; $1">')
    expect(page.text).toMatch(/og:description" content="[^"]*Main hall\. Fun &amp; games"/)
    expect(page.headers['content-security-policy']).toContain("default-src 'self'")
    await request(app).get('/e/nothing-here').expect(404)
    expect((await request(app).get('/app').expect(200)).text).toContain('know who really paid')
    await request(app).get('/icon.svg').expect(200)
    await request(app).get('/missing.js').expect(404)
    await request(app).get('/api/nothing').expect(404)
    await request(app).get('/..%2f..%2fpackage.json').expect((r) => expect(r.text).not.toContain('"pakkapaid"'))
    expect(readFileSync(path.join(webDir, 'index.html'), 'utf8')).toContain('<title>x</title>')
  })
})
