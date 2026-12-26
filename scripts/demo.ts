import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { loadConfig } from '../server/config.ts'
import { createPool } from '../server/db.ts'
import { smtpMailer } from '../server/mail.ts'
import { serve, stopOnSignal } from '../server/serve.ts'
import { addDays } from '../shared/engine/dates.ts'
import { indiaDay } from '../shared/dates.ts'
import type { OwnEvent, TicketPage } from '../shared/types.ts'
import { random, slash, upiRef, type Payment } from '../test/engine/bank.ts'
import { hdfc } from '../test/engine/layouts.ts'

const root = path.resolve(import.meta.dirname, '..')
const port = Number(process.env.PORT ?? 4420)
const name = port === 4420 ? 'pakkapaid_demo' : `pakkapaid_demo_${port}`
const admin = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://pakkapaid:pakkapaid@127.0.0.1:5546/postgres')
const client = new pg.Client({ connectionString: admin.toString() })
await client.connect()
await client.query(`drop database if exists ${client.escapeIdentifier(name)} with (force)`)
await client.query(`create database ${client.escapeIdentifier(name)}`)
await client.end()
const url = new URL(admin)
url.pathname = `/${name}`

const config = loadConfig({
  DATABASE_URL: url.toString(), PORT: String(port), OPERATOR_UPI_ID: 'pakkapaid.demo@okbank', OPERATOR_NAME: 'PakkaPaid demo', OPERATOR_EMAIL: 'operator@example.com',
})
const db = createPool(config.databaseUrl)
const { stop } = await serve({ db, config, mailer: smtpMailer(config), webDir: path.join(root, 'dist') })
stopOnSignal(stop)

const session = () => {
  let cookie = ''
  return async <T>(route: string, method: string, body: object) => {
    const res = await fetch(`http://localhost:${port}/api${route}`, {
      method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${await res.text()}`)
    cookie ||= res.headers.get('set-cookie')?.split(';')[0] ?? ''
    return (await res.json()) as T
  }
}
const organiser = session()
const operator = session()
const visitor = session()
const password = 'demo password'
await organiser('/auth/signup', 'POST', { email: 'demo@example.com', password, name: 'IIIT Robotics Club' })
await operator('/auth/signup', 'POST', { email: 'operator@example.com', password, name: 'PakkaPaid operator' })
await db.query(`update users set is_operator = true where email = 'operator@example.com'`)

const today = indiaDay(new Date())
const at = (day: string, time: string) => `${day}T${time}:00+05:30`
const live = async (draft: object) => {
  const event = await organiser<OwnEvent>('/my/events', 'POST', draft)
  return organiser<OwnEvent>(`/my/events/${event.id}/status`, 'POST', { status: 'live' })
}
const common = { closesAt: null, payeeName: 'Asha Rao', upiId: 'asha.rao@okbank', upiIsBusiness: false, contact: '9876543210' }
const robowars = await live({
  ...common, title: 'Robowars 2027', venue: 'Open air theatre, main campus', startsAt: at(addDays(today, 18), '10:00'),
  description: 'Two rings, three weight classes and one trophy. Bring your bot by 9:30 am for the safety check.\n\nWatching only? Take a spectator ticket.',
  tickets: [{ name: 'Spectator', pricePaise: 20_000, seats: 300 }, { name: 'Team of up to 4', pricePaise: 120_000, seats: 32 }],
  questions: [{ label: 'College', required: true, options: [] }, { label: 'T-shirt size', required: false, options: ['S', 'M', 'L', 'XL'] }],
})
const workshop = await live({
  ...common, title: 'First steps in PCB design', venue: 'Electronics lab', startsAt: at(addDays(today, 6), '14:00'), description: 'Free workshop. Bring a laptop.',
  tickets: [{ name: 'Seat', pricePaise: 0, seats: 40 }], questions: [],
})
await organiser('/my/events', 'POST', {
  ...common, title: 'Drone racing trials', venue: '', startsAt: at(addDays(today, 40), '09:00'), description: '', tickets: [{ name: 'Pilot', pricePaise: 35_000, seats: null }], questions: [],
})

const FIRST = ['Aarav', 'Diya', 'Kabir', 'Meera', 'Rohan', 'Sneha', 'Vikram', 'Ananya', 'Farhan', 'Pooja', 'Nikhil', 'Tara', 'Imran', 'Kavya', 'Arjun', 'Ishita', 'Dev', 'Lakshmi', 'Joel', 'Sana', 'Harsh', 'Nandini']
const LAST = ['Kulkarni', 'Reddy', 'Khan', 'Iyer', 'Patil', 'Das', 'Sharma', 'Hegde', 'Nair', 'Singh', 'Desai', 'Bose', 'Mathew']
const COLLEGES = ['IIIT Dharwad', 'KLE Tech', 'SDMCET', 'NIT Surathkal', 'BVB Hubballi']
const r = random(27)
const people = Array.from({ length: 64 }, (_, i) => {
  const first = FIRST[(i * 7) % FIRST.length]!
  const last = LAST[(i * 5 + Math.floor(i / 13)) % LAST.length]!
  const team = i % 4 === 1
  const day = addDays(today, -12 + Math.floor((i * 11) / 64))
  return { first, last, name: `${first} ${last}`, team, day, due: team ? 120_000 : 20_000, ref: upiRef(day, r) }
})
const swap = (ref: string) => ref.replace(/(.)(.)(?=..$)/, (_, a: string, b: string) => (a === b ? `${a}${(Number(b) + 1) % 10}` : b + a))
const other = (day: string) => upiRef(day, r)
type Case = { typed?: string; paid?: number; none?: true; day?: string; payer?: string }
const special: Record<number, Case> = {
  6: { typed: swap(people[6]!.ref) },
  14: { payer: 'PRAKASH JADHAV' },
  17: { typed: swap(people[17]!.ref) },
  22: { typed: people[10]!.ref, none: true },
  20: { payer: `SURESH ${people[20]!.last.toUpperCase()}` },
  31: { paid: 2_000 },
  35: { payer: 'GEETA BHAT' },
  38: { typed: other(people[38]!.day), none: true },
  45: { typed: people[41]!.ref, none: true },
  49: { typed: other(people[49]!.day), none: true },
  53: { typed: '', none: true },
  58: { typed: '', none: true },
  61: { typed: '' },
  63: { day: today, typed: other(today), none: true },
}

const bank: Payment[] = []
const rows: string[][] = []
for (const [i, person] of people.entries()) {
  const { typed = person.ref, paid = person.due, none, day = person.day, payer = person.name.toUpperCase() } = special[i] ?? {}
  const phone = `98${String(45_012_345 + i * 716_253).padStart(8, '0').slice(0, 8)}`
  const { token } = await visitor<{ token: string }>(`/events/${robowars.slug}/registrations`, 'POST', {
    key: `demo-registration-${i}`, ticketId: robowars.tickets[person.team ? 1 : 0]!.id, quantity: 1, name: person.name, phone,
    email: `${person.first}.${person.last}${i}@example.com`, answers: { [robowars.questions[0]!.id]: COLLEGES[i % 5]!, [robowars.questions[1]!.id]: ['S', 'M', 'L', 'XL'][i % 4]! },
  })
  if (typed) await visitor<TicketPage>(`/registrations/${token}/payments`, 'POST', { ref: typed, payerName: '' })
  const when = at(day, `${String(9 + (i % 11)).padStart(2, '0')}:${String((i * 17) % 60).padStart(2, '0')}`)
  await db.query('update registrations set created_at = least($2, now()), claimed_at = case when claimed_at is not null then least($2, now()) end where token = $1', [token, when])
  await db.query('update payments set created_at = least($2, now()) where registration_id = (select id from registrations where token = $1)', [token, when])
  rows.push([when.replace('T', ' ').slice(0, 16), person.name, phone, person.team ? 'Team of up to 4 - ₹1200' : 'Spectator - ₹200', typed])
  if (!none) {
    bank.push({ date: day, side: 'credit', paise: paid, ref: person.ref, name: payer, upiId: `${person.first}${i}@okbank`.toLowerCase(), bank: 'SBIN', note: 'Robowars', balance: 0 })
  }
}
for (let i = 0; i < 9; i++) {
  const day = addDays(today, -12 + i)
  const shop = ['CAMPUS XEROX', 'SRI SAI STORES', 'TROPHY HOUSE'][i % 3]!
  bank.push({ date: day, side: 'debit', paise: 4_000 + i * 3_100, ref: upiRef(day, r), name: shop, upiId: 'shop@okbank', bank: 'HDFC', note: 'UPI', balance: 0 })
}
for (const [i, payer] of ['HARINI SUBRAMANIAN', 'MOHIT AGARWAL'].entries()) {
  const day = addDays(today, -8 + i * 3)
  bank.push({ date: day, side: 'credit', paise: i ? 120_000 : 20_000, ref: upiRef(day, r), name: payer, upiId: `payer${i}@okbank`, bank: 'ICIC', note: 'UPI', balance: 0 })
}
bank.sort((a, b) => a.date.localeCompare(b.date))
let balance = 1_245_000
for (const payment of bank) payment.balance = balance += payment.side === 'credit' ? payment.paise : -payment.paise

const folder = path.join(root, '.demo', String(port))
await mkdir(folder, { recursive: true })
const look = {
  before: ['HDFC BANK LTD', 'MS ASHA RAO', 'Account No : 50100012345678', 'Statement of account', `From : ${slash(addDays(today, -14))} To : ${slash(addDays(today, -1))}`],
  after: ['STATEMENT SUMMARY :-', 'Opening Balance   Dr Count   Cr Count   Debits   Credits   Closing Bal'],
}
const statement = path.join(folder, 'statement.pdf')
await writeFile(statement, await hdfc(bank, look))
await writeFile(path.join(folder, 'statement-with-password.pdf'), await hdfc(bank, { ...look, password: 'ASHA1990' }))
const cell = (text: string) => (/[",]/.test(text) ? `"${text}"` : text)
await writeFile(path.join(folder, 'google-form.csv'), [['Timestamp', 'Name', 'Phone number', 'Ticket', 'UPI transaction ID'], ...rows].map((row) => row.map(cell).join(',')).join('\r\n'))

for (let i = 0; i < 23; i++) {
  const person = people[(i * 3) % 64]!
  await visitor(`/events/${workshop.slug}/registrations`, 'POST', {
    key: `demo-workshop-${i}`, ticketId: workshop.tickets[0]!.id, quantity: 1, name: person.name, phone: `97${String(31_002_345 + i * 912_113)}`, email: `${person.first}.${i}@example.com`, answers: {},
  })
}

console.log(`
PakkaPaid demo: ${config.baseUrl}
All names, numbers and payments are made up. Everything is reset at each start.

1. See the event page like a participant
   ${config.baseUrl}/e/${robowars.slug}

2. Log in as the organiser: demo@example.com, password: ${password}
   Open "Robowars 2027", choose "Check payments" and drop in this statement:
   ${statement}
   (statement-with-password.pdf next to it is the same file, password ASHA1990)

3. Try the checker without an account at ${config.baseUrl}/check
   with google-form.csv from the same folder and the same statement.

4. Passes and reports: log in as operator@example.com, password: ${password}, and open ${config.baseUrl}/operator

Press Ctrl+C to stop.`)
