import { addDays, isoDate } from '../../shared/engine/dates.ts'

export function random(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    chance: (share: number) => next() < share,
  }
}

export type Random = ReturnType<typeof random>

export interface Payment {
  date: string
  side: 'credit' | 'debit'
  paise: number
  ref: string
  name: string
  upiId: string
  bank: string
  note: string
  balance: number
}

const FIRST = ['RAHUL', 'PRIYA', 'ANANYA', 'KARTHIK', 'SNEHA', 'ARJUN', 'MEERA', 'VIKRAM', 'DIVYA', 'ROHAN', 'KAVYA', 'IMRAN', 'POOJA', 'NIKHIL']
const LAST = ['KUMAR', 'SHARMA', 'REDDY', 'PATIL', 'IYER', 'NAIR', 'KHAN', 'GOWDA', 'DAS', 'SINGH', 'JOSHI', 'HEGDE']
const BANKS = ['SBIN', 'HDFC', 'ICIC', 'UTIB', 'KKBK', 'BARB', 'CNRB', 'YESB']

export function upiRef(date: string, r: Random) {
  const day = Math.round((Date.parse(date) - Date.parse(isoDate(Number(date.slice(0, 4)), 1, 1))) / 86400_000) + 1
  return `${date[3]}${String(day).padStart(3, '0')}${String(r.int(0, 99_999_999)).padStart(8, '0')}`
}

export function payments(count: number, seed = 1, start = '2026-12-01', days = 28): Payment[] {
  const r = random(seed)
  let balance = r.int(5_000, 90_000) * 100
  const offsets = Array.from({ length: count }, () => r.int(0, days - 1)).sort((a, b) => a - b)
  return offsets.map((offset) => {
    const date = addDays(start, offset)
    const credit = r.chance(0.75) || balance < 300_000
    const paise = credit ? r.pick([30_000, 50_000, 49_900, 150_000, 20_050]) : r.int(20, 2_000) * 100
    balance += credit ? paise : -paise
    const first = r.pick(FIRST)
    const last = r.pick(LAST)
    const upiId = r.chance(0.35) ? `9${String(r.int(0, 999_999_999)).padStart(9, '0')}@ybl` : `${first}.${last}${r.int(1, 99)}@ok${r.pick(['sbi', 'axis', 'icici', 'hdfcbank'])}`.toLowerCase()
    return {
      date, side: credit ? 'credit' : 'debit', paise, ref: upiRef(date, r), name: `${first} ${last}`, upiId,
      bank: r.pick(BANKS), note: r.pick(['UPI', 'Robowars', 'fest fee', 'Payment from Ph', 'NA']), balance,
    } satisfies Payment
  })
}

export function money(paise: number) {
  const whole = String(Math.floor(paise / 100))
  const last = whole.slice(-3)
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')
  return `${rest ? `${rest},` : ''}${last}.${String(paise % 100).padStart(2, '0')}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const split = (iso: string) => iso.split('-') as [string, string, string]
export const slash = (iso: string) => split(iso).reverse().join('/')
export const dash = (iso: string) => split(iso).reverse().join('-')
export const shortYear = (iso: string) => `${split(iso)[2]}/${split(iso)[1]}/${split(iso)[0].slice(2)}`
export const named = (iso: string, mark = ' ') => [split(iso)[2], MONTHS[Number(split(iso)[1]) - 1], split(iso)[0]].join(mark)
export const monthFirst = (iso: string) => `${MONTHS[Number(split(iso)[1]) - 1]} ${split(iso)[2]}, ${split(iso)[0]}`
export const dayMonth = (iso: string) => `${split(iso)[2]} ${MONTHS[Number(split(iso)[1]) - 1]}`

export const narration = {
  hdfc: (p: Payment) => `UPI-${p.name}-${p.upiId.toUpperCase()}-${p.bank}0001234-${p.ref}-${p.note.toUpperCase()}`,
  sbi: (p: Payment) => `${p.side === 'credit' ? 'DEP TFR   UPI/CR' : 'WDL TFR   UPI/DR'}/${p.ref}/${p.name.slice(0, 8)}/${p.bank}/${p.upiId.slice(0, 10)}/${p.note.slice(0, 7)}`,
  icici: (p: Payment) => `UPI/${p.name.slice(0, 10)}/${p.upiId}/${p.note}/${p.bank === 'SBIN' ? 'State Bank Of I' : 'HDFC BANK LTD'}/${p.ref}/ICI${p.ref.slice(3)}ab7`,
  axis: (p: Payment) => `UPI/P2A/${p.ref}/${p.name}/${p.bank}/${p.note}`,
  kotak: (p: Payment) => `UPI/${p.name}/${p.ref}/${p.note}`,
  canara: (p: Payment) => `UPI/${p.side === 'credit' ? 'CR' : 'DR'}/${p.ref}/${p.name}/${p.bank}/**${p.upiId.slice(2)}/${p.note}//YBL${p.ref}77/${slash(p.date)} 10:22:11`,
  pnb: (p: Payment) => `UPI/${p.ref}/${p.side === 'credit' ? 'CR' : 'DR'}/${p.name}/${p.bank}/${p.upiId}`,
}
