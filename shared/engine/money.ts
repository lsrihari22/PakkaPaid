export type Side = 'credit' | 'debit'

export interface Amount {
  paise: number
  side: Side | null
}

const AMOUNT =
  /^([+\-−–])?\s*(?:₹|rs\.?|inr)?\s*([+\-−–])?\s*(\()?\s*(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?\s*(?:\/\s*[-–=]?)?\s*(\))?\s*(?:₹|inr|rs\.?)?\s*(?:\(?\s*(cr|dr|c|d|credit|debit)\.?\s*\)?)?$/i

export function parseAmount(text: string): Amount | null {
  const m = AMOUNT.exec(text.replace(/\s+/g, ' ').trim())
  if (!m) return null
  const [, signA, signB, open, whole, decimals, close, mark] = m
  const digits = whole!.replaceAll(',', '')
  if (digits.length > 10 || (digits.length > 8 && decimals === undefined && !whole!.includes(','))) return null
  const paise = Number(digits) * 100 + Number((decimals ?? '').padEnd(2, '0'))
  const sign = signA ?? signB
  let side: Side | null = null
  if (mark) side = mark.toLowerCase().startsWith('c') ? 'credit' : 'debit'
  else if (open && close) side = 'debit'
  else if (sign) side = sign === '+' ? 'credit' : 'debit'
  return { paise, side }
}

export const looksLikeMoney = (text: string) =>
  /(\d\.\d{2}\b|₹|\brs\.?\s*\d|\binr\b)/i.test(text) && parseAmount(text) !== null

const whole = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const exact = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 })

export const rupees = (paise: number) => (paise % 100 === 0 ? whole : exact).format(paise / 100)

export const plainRupees = (paise: number) => `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`
