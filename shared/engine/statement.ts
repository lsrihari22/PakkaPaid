import { detectOrder, findDate, type FoundDate, type Order } from './dates.ts'
import { looksLikeMoney, parseAmount, type Amount, type Side } from './money.ts'
import { extractRefs } from './refs.ts'

export type Grid = string[][]

export interface Row {
  id: number
  date: string | null
  side: Side | 'unknown'
  paise: number
  refs: string[]
  text: string
  payer: string
  balance: number | null
}

export interface Statement {
  rows: Row[]
  from: string | null
  to: string | null
  coveredTo: string | null
  sidesKnown: boolean
  balance: { checked: number; ok: number }
  unread: number
}

type Role = 'date' | 'valueDate' | 'credit' | 'debit' | 'amount' | 'side' | 'balance' | 'status' | 'text'

const SIDE_TITLES =
  /^(dr ?\/ ?cr|cr ?\/ ?dr|dr cr|cr dr|debit ?\/ ?credit|credit ?\/ ?debit|(txn|tran|transaction|entry)? ?type|d ?\/ ?c|c ?\/ ?d)$/
const MONEY_IN = /\b(deposits?|credits?|credited|cr|money in|paid in|received)\b/
const MONEY_OUT = /\b(withdrawals?|withdra\w*|debits?|debited|dr|money out|paid out)\b/

export function roleOf(title: string): Role | null {
  const t = title
    .toLowerCase()
    .replace(/[^a-z0-9/]+/g, ' ')
    .trim()
  if (!t || t.length > 60) return null
  if (SIDE_TITLES.test(t)) return 'side'
  if (/\b(balance|bal)\b/.test(t)) return 'balance'
  if (MONEY_IN.test(t) && MONEY_OUT.test(t)) return 'amount'
  if (MONEY_IN.test(t) && !/\b(date|account|bank|to|by|from)\b/.test(t)) return 'credit'
  if (MONEY_OUT.test(t) && !/\b(date|account|bank|to|by|from)\b/.test(t)) return 'debit'
  if (/\b(amount|amt)\b/.test(t)) {
    return /\b(fee|fees|mdr|gst|tax|net|settle\w*|refund\w*|charges?|commission|tip)\b/.test(t) ? null : 'amount'
  }
  if (/\bvalue\b/.test(t) && /\b(date|dt)\b/.test(t)) return 'valueDate'
  if (/\b(date|dt|timestamp)\b/.test(t)) return 'date'
  if (/\bstatus\b/.test(t)) return 'status'
  if (/\b(narration|description|particulars|remarks?|details?)\b/.test(t)) return 'text'
  return null
}

export interface Columns {
  date: number
  valueDate: number
  credit: number
  debit: number
  amount: number
  side: number
  balance: number
  status: number
}

export function readHeader(titles: string[]): { columns: Columns; score: number } | null {
  const roles = titles.map(roleOf)
  const at = (role: Role) => roles.indexOf(role)
  const columns: Columns = {
    date: at('date'),
    valueDate: at('valueDate'),
    credit: at('credit'),
    debit: at('debit'),
    amount: at('amount'),
    side: at('side'),
    balance: at('balance'),
    status: at('status'),
  }
  if (columns.date < 0) columns.date = columns.valueDate
  if (columns.amount >= 0) {
    const after = roles.findIndex((role, i) => role === 'side' && i > columns.amount)
    if (after >= 0) columns.side = after
  }
  const score = new Set(roles.filter(Boolean)).size
  const usable = columns.date >= 0 && (columns.credit >= 0 || columns.amount >= 0) && score >= 2
  return usable ? { columns, score } : null
}

function findHeader(grid: Grid) {
  let best: { index: number; columns: Columns; score: number } | null = null
  for (const [index, titles] of grid.entries()) {
    const header = readHeader(titles.map((title) => title.replace(/\s+/g, ' ')))
    if (header && header.score > (best?.score ?? 0)) best = { index, ...header }
    if (best && index > best.index + 40) break
  }
  return best
}

const RECEIVED = /\b(received from|credited|credit|cr|deposit|money received|dep tfr|by transfer|neft cr|imps cr)\b/i
const SENT = /\b(paid to|sent to|debited|debit|dr|withdrawal|money sent|wdl tfr|to transfer)\b/i
const FAILED = /\b(fail\w*|declin\w*|pending|cancel\w*|expired|reject\w*|reversed|refunded|initiated)\b/i
const CLOSING = /^(\W*)(total|grand total|opening balance|closing balance|statement summary|end of statement|page \d+|summary|brought forward|carried forward)\b/i

function sideFromWords(text: string): Side | 'unknown' {
  const received = text.search(RECEIVED)
  const sent = text.search(SENT)
  if (received < 0 && sent < 0) return 'unknown'
  if (sent < 0) return 'credit'
  if (received < 0) return 'debit'
  return received < sent ? 'credit' : 'debit'
}

const NOISE = new Set(
  `upi upiar upiab cr dr by to transfer tfr dep wdl payment from phone sent using paid via received p2a p2m p2v mob neft imps
   rtgs bank banks state india hdfc icici axis kotak sbin sbi utib icic barb punb cnrb ubin yesb idfb indb fdrl kkbk pnb
   canara union baroda ltd limited gpay phonepe paytm bhim cred amazon pay india no na ref utr rrn txn id transaction trf
   merchant collect intent credited debited credit debit account ac of the`.split(/\s+/),
)

const NAMED = /\b(?:received from|paid to|sent to|transferred (?:to|from))\s*:?\s+([^\n/|]+)/i

export function guessPayer(raw: string): string {
  const named = NAMED.exec(raw)?.[1]!.split(/\s+(?=(?:upi|utr|ref|txn|transaction|on|via|using)\b)|\s*\d/i)[0]!.trim()
  if (named && /[a-z]{2}/i.test(named)) return named.slice(0, 60)
  const text = raw.replace(/\n/g, ' ')
  const parts = text
    .split(/[/|\n]|\s-\s|-(?=[A-Za-z])|(?<=[A-Za-z])-/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
  let best = ''
  for (const part of parts) {
    if (/[@\d]/.test(part) || !/[a-z]{3}/i.test(part)) continue
    const words = part.split(' ').map((word) => word.toLowerCase().replace(/[^a-z]/g, ''))
    const noise = words.filter((word) => NOISE.has(word)).length
    const useful = words.filter((word) => word.length >= 3 && !NOISE.has(word)).length
    if (useful && useful >= noise) {
      best = part
      break
    }
  }
  return (best || (/[\w.-]+@[a-z][a-z0-9]*/i.exec(text)?.[0] ?? '')).slice(0, 60)
}

const spaced = (text: string) => text.replace(/\s+/g, ' ').trim()
const joined = (text: string) => text.replace(/\s*\n\s*/g, '')

interface Draft {
  date: string | null
  side: Side | 'unknown'
  paise: number
  balance: number | null
  cells: string[]
}

function toRow(draft: Draft, id: number): Row {
  const cells = draft.cells.filter((cell) => cell.trim())
  const refs = new Set<string>()
  for (const cell of cells) {
    for (const ref of extractRefs(spaced(cell))) refs.add(ref)
    for (const ref of extractRefs(joined(cell))) refs.add(ref)
  }
  const text = cells.map(spaced).join(' | ')
  return { id, date: draft.date, side: draft.side, paise: draft.paise, refs: [...refs], text, payer: guessPayer(cells.join(' | ')), balance: draft.balance }
}

function readTable(grid: Grid, header: { index: number; columns: Columns }, today: string) {
  const { columns } = header
  const drafts: Draft[] = []
  const body = grid.slice(header.index + 1)
  const order: Order = detectOrder(body.map((cells) => cells[columns.date] ?? ''))
  const known = new Set(Object.values(columns).filter((i) => i >= 0))
  const cell = (cells: string[], i: number) => (i >= 0 ? (cells[i] ?? '').trim() : '')
  let open = false
  let closed = false
  let unread = 0

  for (const cells of body) {
    const filled = cells.filter((c) => c.trim())
    if (!filled.length) continue
    if (readHeader(cells)) {
      open = false
      continue
    }
    const date =
      findDate(spaced(cell(cells, columns.date)), today, order) ?? findDate(spaced(cell(cells, columns.valueDate)), today, order)
    const texts = cells.map((value, i) => (known.has(i) ? '' : value))
    if (!date) {
      const money = [columns.credit, columns.debit, columns.amount].some((i) => (parseAmount(cell(cells, i))?.paise ?? 0) > 0)
      if (CLOSING.test(filled[0]!.trim())) {
        open = false
        closed = true
      } else if (money) {
        if (!closed) unread++
        open = false
      } else if (open) {
        const last = drafts.at(-1)!
        texts.forEach((value, i) => {
          if (value.trim()) last.cells[i] = last.cells[i] ? `${last.cells[i]}\n${value.trim()}` : value.trim()
        })
      }
      continue
    }

    closed = false
    const words = texts.map(spaced).join(' ')
    let paise = 0
    let side: Side | 'unknown' = 'unknown'
    if (columns.credit >= 0 || columns.debit >= 0) {
      const credit = parseAmount(cell(cells, columns.credit))
      const debit = parseAmount(cell(cells, columns.debit))
      if (credit?.paise) [paise, side] = [credit.paise, credit.side ?? 'credit']
      else if (debit?.paise) [paise, side] = [debit.paise, credit === null && debit.side === 'credit' ? 'credit' : 'debit']
    }
    if (!paise && columns.amount >= 0) {
      const amount = parseAmount(cell(cells, columns.amount))
      if (amount?.paise) {
        const mark = cell(cells, columns.side)
        paise = amount.paise
        side = amount.side ?? (/^\W*(cr|credit|c)\b/i.test(mark) ? 'credit' : /^\W*(dr|debit|d)\b/i.test(mark) ? 'debit' : sideFromWords(words))
      }
    }
    open = true
    if (!paise) {
      open = false
      if (/\d{12}/.test(words)) unread++
      continue
    }
    if (FAILED.test(cell(cells, columns.status))) {
      open = false
      continue
    }
    drafts.push({ date: date.iso, side, paise, balance: parseAmount(cell(cells, columns.balance))?.paise ?? null, cells: texts })
  }
  return { drafts, unread }
}

function readLoose(grid: Grid, today: string) {
  const drafts: Draft[] = []
  let unread = 0
  for (const cells of grid) {
    const values = cells.map((c) => c.trim()).filter(Boolean)
    if (!values.length || CLOSING.test(values.join(' '))) continue
    let date: string | null = null
    const money: Amount[] = []
    const plain: Amount[] = []
    const rest: string[] = []
    values.forEach((value, position) => {
      const found: FoundDate | null = date ? null : findDate(value, today)
      if (found) {
        date = found.iso
        const tail = value.slice(found.length).trim()
        if (tail) rest.push(tail)
      } else if (looksLikeMoney(value)) money.push(parseAmount(value)!)
      else if (position && /^\d{1,6}$/.test(value)) plain.push(parseAmount(value)!)
      else rest.push(value)
    })
    const words = rest.join(' ')
    for (const m of words.matchAll(/(?:₹|\brs\.?|\binr)\s*(\d[\d,]*(?:\.\d{1,2})?)|(?<![\d,.])(\d[\d,]*\.\d{2})(?![\d.])/gi)) {
      const amount = parseAmount((m[1] ?? m[2])!)
      if (amount) money.push(amount)
    }
    const refs = extractRefs(words)
    const amounts = (money.length ? money : plain).filter((m) => m.paise > 0)
    const [amount] = amounts
    if (!amount) {
      if (refs.length) unread++
      continue
    }
    if (!refs.length && !date) continue
    const balance = amounts.length > 1 ? amounts.at(-1)!.paise : null
    drafts.push({ date, side: amount.side ?? sideFromWords(words), paise: amount.paise, balance, cells: rest })
  }
  return { drafts, unread }
}

function checkBalances(rows: Draft[]) {
  const run = (step: 1 | -1) => {
    let checked = 0
    let ok = 0
    const fixes: [Draft, Side][] = []
    const list = step === 1 ? rows : rows.toReversed()
    for (let i = 1; i < list.length; i++) {
      const before = list[i - 1]!.balance
      const row = list[i]!
      if (before === null || row.balance === null) continue
      checked++
      const change = row.balance - before
      if (Math.abs(change) !== row.paise) continue
      ok++
      const side: Side = change > 0 ? 'credit' : 'debit'
      if (row.side !== side) fixes.push([row, side])
    }
    return { checked, ok, fixes }
  }
  const forward = run(1)
  const backward = run(-1)
  const best = backward.ok > forward.ok ? backward : forward
  if (best.ok >= best.checked * 0.6) for (const [row, side] of best.fixes) row.side = side
  return { checked: best.checked, ok: best.ok }
}

function coveredUntil(preamble: Grid, today: string) {
  let end: string | null = null
  for (const cells of preamble) {
    const line = cells.map(spaced).filter(Boolean).join(' ')
    const labelled = /\b(?:end date|to date|date to)\b\W*(.*)$/i.exec(line)
    const range = /\b(?:to|till|until|upto|up to)\b\s*:?\s*(.*)$/i.exec(line.replace(/^.*?\b(from|period|between|statement)\b/i, ''))
    const dash = /\d{2}\s*[-–—]\s+([\da-z].*)$/i.exec(line)
    for (const tail of [labelled?.[1], range?.[1], dash?.[1]]) {
      const date = tail ? findDate(tail, today) : null
      if (!date) continue
      if (!date.partial && date.iso <= today && (!end || date.iso > end)) end = date.iso
      break
    }
  }
  return end
}

export function readGrid(grid: Grid, today: string): Statement {
  const header = findHeader(grid)
  const { drafts, unread } = header ? readTable(grid, header, today) : readLoose(grid, today)
  const balance = checkBalances(drafts)
  const rows = drafts.map(toRow)
  return summarize(rows, unread, balance, header ? coveredUntil(grid.slice(0, header.index), today) : null)
}

function summarize(rows: Row[], unread: number, balance: { checked: number; ok: number }, end: string | null): Statement {
  const dates = rows.flatMap((row) => (row.date ? [row.date] : [])).sort()
  const to = dates.at(-1) ?? null
  const sidesKnown = rows.some((row) => row.side !== 'unknown')
  return {
    rows: rows.map((row, id) => ({ ...row, id })),
    from: dates[0] ?? null,
    to,
    coveredTo: end && (!to || end > to) ? end : to,
    sidesKnown,
    balance,
    unread,
  }
}

const keyOf = (row: Row) => [row.date, row.side, row.paise, row.balance, row.refs.join(','), row.refs.length ? '' : row.text].join('~')

export function mergeStatements(parts: Statement[]): Statement {
  if (parts.length === 1) return parts[0]!
  const rows: Row[] = []
  const counts = new Map<string, number>()
  for (const part of parts) {
    const here = new Map<string, number>()
    for (const row of part.rows) {
      const key = keyOf(row)
      const n = (here.get(key) ?? 0) + 1
      here.set(key, n)
      if (n > (counts.get(key) ?? 0)) {
        counts.set(key, n)
        rows.push(row)
      }
    }
  }
  const latest = parts.flatMap((part) => (part.coveredTo ? [part.coveredTo] : [])).sort().at(-1) ?? null
  const total = (pick: (part: Statement) => number) => parts.reduce((sum, part) => sum + pick(part), 0)
  return summarize(rows, total((p) => p.unread), { checked: total((p) => p.balance.checked), ok: total((p) => p.balance.ok) }, latest)
}
