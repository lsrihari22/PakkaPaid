export type Order = 'dmy' | 'mdy'

export interface FoundDate {
  iso: string
  length: number
  partial: boolean
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const ISO = /^\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/
const NUMERIC = /^\s*(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/
const DAY_NAME = /^\s*(\d{1,2})(?:st|nd|rd|th)?[\s\-/.,]*([a-z]{3,9})\.?[\s\-/.,'’]*(\d{4}|\d{2})(?![\d:])/i
const NAME_DAY = /^\s*([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s+(\d{4})(?!\d)/i
const DAY_ONLY = /^\s*(\d{1,2})[\s\-/]*([a-z]{3,9})(?![a-z])/i
const TIME = /^[\s,T]*\d{1,2}[:.]\d{2}(?:[:.]\d{2}(?:\.\d+)?)?\s*(?:[ap]\.?m\.?)?(?![\d/])/i

const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1

export const isoDate = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`

function valid(y: number, m: number, d: number) {
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1) return null
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate() ? isoDate(y, m, d) : null
}

export const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400_000).toISOString().slice(0, 10)

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000)

export function findDate(text: string, today: string, order: Order = 'dmy'): FoundDate | null {
  const year = (value: string) => (value.length === 2 ? 2000 + Number(value) : Number(value))
  let iso: string | null = null
  let partial = false
  let m = ISO.exec(text)
  if (m) iso = valid(Number(m[1]), Number(m[2]), Number(m[3]))
  if (!iso && (m = NUMERIC.exec(text))) {
    const [a, b] = [Number(m[1]), Number(m[2])]
    iso = order === 'dmy' ? valid(year(m[3]!), b, a) : valid(year(m[3]!), a, b)
  }
  if (!iso && (m = DAY_NAME.exec(text)) && month(m[2]!)) iso = valid(year(m[3]!), month(m[2]!), Number(m[1]))
  if (!iso && (m = NAME_DAY.exec(text)) && month(m[1]!)) iso = valid(Number(m[3]), month(m[1]!), Number(m[2]))
  if (!iso && (m = DAY_ONLY.exec(text)) && month(m[2]!)) {
    const thisYear = Number(today.slice(0, 4))
    iso = valid(thisYear, month(m[2]!), Number(m[1]))
    if (iso && iso > addDays(today, 1)) iso = valid(thisYear - 1, month(m[2]!), Number(m[1]))
    partial = iso !== null
  }
  if (!iso || !m) return null
  const time = TIME.exec(text.slice(m[0].length))
  return { iso, length: m[0].length + (time?.[0].length ?? 0), partial }
}

export function wholeDate(text: string, today: string, order: Order = 'dmy') {
  const found = findDate(text, today, order)
  return found && text.slice(found.length).trim() === '' ? found : null
}

export function detectOrder(values: string[]): Order {
  for (const value of values) {
    const m = NUMERIC.exec(value)
    if (!m) continue
    if (Number(m[1]) > 12) return 'dmy'
    if (Number(m[2]) > 12) return 'mdy'
  }
  return 'dmy'
}
