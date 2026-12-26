import { detectOrder, findDate } from './dates.ts'
import type { Claim } from './match.ts'
import { parseAmount } from './money.ts'
import { extractRefs, readRefs } from './refs.ts'
import type { Grid } from './statement.ts'

export interface FormColumns {
  name: number
  ref: number
  amount: number
  time: number
  contact: number
}

export interface FormSheet {
  titles: string[]
  body: Grid
  guess: FormColumns
}

export interface FormClaim extends Claim {
  row: number
  typed: string
  contact: string
}

const REF_TITLE = /\b(utr|rrn|upi ref\w*|ref(erence)? ?(no|number|id)?|transaction ?(id|no|number|ref\w*)|txn ?(id|no|number)|payment (id|number|ref\w*))\b/i
const NOT_PERSON = /\b(team|event|college|institute|school|company|upi|account|file|bank|father|mother|guardian|department|branch|workshop|holder)\b/i
const AMOUNT_TITLE = /\b(amount|fees?|price|cost|total|ticket|pass|category|plan)\b/i
const TIME_TITLE = /\b(timestamp|submitted|time|date)\b/i
const CONTACT_TITLE = /\b(phone|mobile|whats ?app|contact|email|e-mail|mail)\b/i

const share = (cells: string[], test: (cell: string) => boolean) => {
  const filled = cells.filter((cell) => cell.trim())
  return filled.length ? filled.filter(test).length / filled.length : 0
}

export function amountIn(text: string): number | null {
  const plain = parseAmount(text)
  if (plain && plain.paise > 0) return plain.paise
  const marked = [...text.matchAll(/(?:₹|\brs\.?|\binr)\s*(\d[\d,]*(?:\.\d{1,2})?)|(\d[\d,]*(?:\.\d{1,2})?)\s*(?:₹|\/-|\brs\b|\brupees\b|\binr\b)/gi)]
  const last = marked.at(-1)
  const amount = last ? parseAmount((last[1] ?? last[2])!) : null
  return amount && amount.paise > 0 ? amount.paise : null
}

function pick(count: number, score: (index: number) => number, least: number) {
  let best = -1
  let top = least
  for (let i = 0; i < count; i++) {
    const value = score(i)
    if (value > top) [best, top] = [i, value]
  }
  return best
}

export function readForm(grid: Grid, today: string): FormSheet {
  const width = Math.max(0, ...grid.map((row) => row.length))
  const start = grid.findIndex((row) => row.filter((cell) => cell.trim()).length >= 2)
  const first = grid[start] ?? []
  const hasTitles = start >= 0 && !first.some((cell) => extractRefs(cell).length || findDate(cell, today) || amountIn(cell))
  const titles = Array.from({ length: width }, (_, i) => (hasTitles ? (first[i] ?? '').replace(/\s+/g, ' ').trim() : '') || `Column ${i + 1}`)
  const body = grid.slice(Math.max(0, start) + (hasTitles ? 1 : 0)).filter((row) => row.some((cell) => cell.trim()))
  const column = (i: number) => body.map((row) => row[i] ?? '')

  const ref = pick(width, (i) => share(column(i), (cell) => readRefs(cell).refs.length > 0) + (REF_TITLE.test(titles[i]!) ? 0.6 : 0), 0.3)
  const rest = (i: number) => i !== ref
  const time = pick(width, (i) => (rest(i) ? share(column(i), (cell) => findDate(cell, today) !== null) * (TIME_TITLE.test(titles[i]!) ? 2 : 1) : 0), 0.6)
  const contact = pick(
    width,
    (i) => {
      if (!rest(i) || i === time) return 0
      const looks = share(column(i), (cell) => /@|^\+?[\d\s-]{10,15}$/.test(cell.trim()))
      return looks + (CONTACT_TITLE.test(titles[i]!) ? 0.5 : 0) + (/phone|mobile|whats/i.test(titles[i]!) ? 0.2 : 0)
    },
    0.6,
  )
  const name = pick(
    width,
    (i) => {
      if (!rest(i) || i === time || i === contact) return 0
      const title = titles[i]!
      const named = /\bname\b/i.test(title) && !NOT_PERSON.test(title) ? 1 : 0
      return named + 0.5 * share(column(i), (cell) => /^[\p{L}][\p{L}\s.']+$/u.test(cell.trim())) + (/^(full |your )?name$/i.test(title) ? 0.3 : 0)
    },
    0.4,
  )
  const amount = pick(
    width,
    (i) => {
      if (!rest(i) || [time, contact, name].includes(i)) return 0
      return (AMOUNT_TITLE.test(titles[i]!) ? 0.6 : 0) + share(column(i), (cell) => amountIn(cell) !== null) * (AMOUNT_TITLE.test(titles[i]!) ? 0.6 : 0.2)
    },
    0.7,
  )
  return { titles, body, guess: { name, ref, amount, time, contact } }
}

export function toClaims(sheet: FormSheet, columns: FormColumns, everyone: number | null, today: string) {
  const claims: FormClaim[] = []
  const seen = new Set<string>()
  let repeated = 0
  let noAmount = 0
  const cell = (row: string[], index: number) => (index >= 0 ? (row[index] ?? '').trim() : '')
  const order = detectOrder(sheet.body.map((row) => cell(row, columns.time)))
  sheet.body.forEach((row, index) => {
    const typed = cell(row, columns.ref)
    const name = cell(row, columns.name)
    const contact = cell(row, columns.contact)
    if (!typed && !name && !contact) return
    const { refs, loose, appId, problem } = readRefs(typed)
    const due = columns.amount >= 0 ? amountIn(cell(row, columns.amount)) : everyone
    if (!due) {
      noAmount++
      return
    }
    const key = [refs.join(), (contact || name).toLowerCase().replace(/[^a-z0-9@]/g, '')].join('|')
    if (refs.length && seen.has(key)) {
      repeated++
      return
    }
    seen.add(key)
    claims.push({
      id: String(index), row: index, name: name || contact || `Row ${index + 2}`, contact, typed, due, refs, loose, problem, codes: appId ? [appId] : [],
      on: findDate(cell(row, columns.time), today, order)?.iso ?? null,
    })
  })
  return { claims, repeated, noAmount }
}
