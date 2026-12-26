import { addDays, daysBetween } from '../../shared/engine/dates.ts'

interface Person {
  name: string
  phone: string
  pass: string
  typed: string
  daysAgo: number
  payer?: string
  arrived?: number
  ref?: string
}

const refOn = (date: string, tail: string) => `${date[3]}${String(daysBetween(`${date.slice(0, 4)}-01-01`, date) + 1).padStart(3, '0')}${tail}`
const slash = (date: string) => date.split('-').reverse().join('/')
const CROWD = ['Ananya Joshi', 'Rohan Singh', 'Kavya Gowda', 'Nikhil Hegde', 'Pooja Menon', 'Imran Khan', 'Tanvi Shah', 'Arjun Pillai', 'Ishita Bose', 'Varun Shetty', 'Neha Gupta', 'Farhan Ali']

export function sample(today: string) {
  const on = (daysAgo: number) => addDays(today, -daysAgo)
  const make = (name: string, daysAgo: number, tail: string, change: Partial<Person> = {}): Person => {
    const ref = refOn(on(daysAgo), tail)
    return { name, phone: `98765${tail.slice(0, 5)}`, pass: 'Entry - ₹500', typed: ref, ref, daysAgo, payer: name.toUpperCase(), arrived: 500, ...change }
  }
  const rahul = make('Rahul Kumar', 5, '30944718')
  const priya = make('Priya Sharma', 4, '27150638')
  const main: Person[] = [
    make('Meera Iyer', 6, '10233471'),
    make('Karthik Nair', 5, '88120945', { pass: 'Team of two - ₹1,000', arrived: 1000 }),
    rahul,
    make('Aman Verma', 5, '30944718', { payer: undefined, arrived: undefined }),
    { ...priya, typed: `${priya.ref!.slice(0, 9)}${priya.ref![10]}${priya.ref![9]}${priya.ref![11]}`, payer: 'PRIYA SHA' },
    make('Sneha Patil', 3, '66408122', { arrived: 50 }),
    make('Vikram Das', 3, '51907764', { arrived: undefined }),
  ]
  const others: Person[] = [
    make('Divya Reddy', 4, '40015533', { typed: 'T2612201104559873210446' }),
    ...CROWD.map((name, i) => make(name, 2 + (i % 6), String(71340915 + i * 3307561).slice(0, 8))),
  ]
  const people = [...main, ...others]

  const form = [
    'Timestamp,Full Name,WhatsApp Number,Which pass?,UPI Transaction ID',
    ...people.map((p) => `${slash(on(p.daysAgo))} 18:2${p.name.length % 10}:11,${p.name},${p.phone},"${p.pass}",${p.typed}`),
  ].join('\r\n')

  let balance = 18_240
  const lines: { date: string; text: string; ref: string; amount: number }[] = people
    .filter((p) => p.arrived)
    .map((p) => ({ date: on(p.daysAgo), text: `UPI-${p.payer}-${p.phone}@YBL-YESB0000001-${p.ref}-FEST`, ref: p.ref!, amount: p.arrived! }))
  lines.push(
    { date: on(6), text: `UPI-CAMPUS CANTEEN-CANTEEN@OKAXIS-UTIB0000022-${refOn(on(6), '90817263')}-UPI`, ref: refOn(on(6), '90817263'), amount: -180 },
    { date: on(4), text: `UPI-SOUND AND LIGHTS-SLRENT@OKSBI-SBIN0000300-${refOn(on(4), '11827364')}-ADVANCE`, ref: refOn(on(4), '11827364'), amount: -2500 },
    { date: on(2), text: `UPI-LAKSHMI RAO-LAKSHMI@OKHDFCBANK-HDFC0001234-${refOn(on(2), '66554433')}-UPI`, ref: refOn(on(2), '66554433'), amount: 500 },
  )
  lines.sort((a, b) => a.date.localeCompare(b.date))
  const statement = [
    'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
    ...lines.map((line) => {
      balance += line.amount
      const day = slash(line.date)
      return `${day},${line.text},${line.ref.padStart(16, '0')},${day},${line.amount < 0 ? (-line.amount).toFixed(2) : ''},${line.amount > 0 ? line.amount.toFixed(2) : ''},${balance.toFixed(2)}`
    }),
  ].join('\r\n')
  return { form, statement, main: main.map((p) => p.name) }
}
