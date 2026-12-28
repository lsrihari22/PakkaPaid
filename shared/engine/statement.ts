import { addDays, daysBetween, detectOrder, findDate, type FoundDate, type Order } from './dates.ts'
import { looksLikeMoney, parseAmount, type Amount, type Side } from './money.ts'
import { daysApart, extractRefs } from './refs.ts'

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

export interface Span {
  from: string
  to: string
}

export interface Statement {
  rows: Row[]
  from: string | null
  to: string | null
  coveredTo: string | null
  complete?: Span[]
  sidesKnown: boolean
  balance: { checked: number; ok: number }
  unread: number
  unreadRefs?: string[]
  unsure?: boolean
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

export const hasHeader = (grid: Grid) => findHeader(grid) !== null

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
   rtgs in out bank banks state india hdfc icici axis kotak sbin sbi utib icic barb punb cnrb ubin yesb idfb indb fdrl kkbk pnb
   canara union baroda ltd limited gpay phonepe paytm bhim cred amazon pay india no na ref utr rrn txn id transaction trf
   merchant collect intent credited debited credit debit account ac of the`.split(/\s+/),
)

const NAMED = /\b(?:received from|paid to|sent to|transferred (?:to|from))\s*:?\s+([^\n/|]+)/i
const UPI_ID = /(?:\d+-\d{1,3}|[\w.]+)@[a-z][a-z0-9]*/i

const pieces = (text: string) => text.split(/[/|:()]|\s-\s|-(?=[A-Za-z])|(?<=[A-Za-z])-/).map((part) => part.replace(/\s+/g, ' ').trim())

function looksLikeName(part: string) {
  if (/[@\d]/.test(part) || !/[a-z]{3}/i.test(part)) return false
  const words = part.split(' ').map((word) => word.toLowerCase().replace(/[^a-z]/g, ''))
  const noise = words.filter((word) => NOISE.has(word)).length
  const useful = words.filter((word) => word.length >= 3 && !NOISE.has(word)).length
  return useful > 0 && useful >= noise
}

export function guessPayer(raw: string): string {
  const named = NAMED.exec(raw)?.[1]!.split(/\s+(?=(?:upi|utr|ref|txn|transaction|on|via|using)\b)|\s*\d/i)[0]!.trim()
  if (named && /[a-z]{2}/i.test(named)) return named.slice(0, 60)
  const text = raw.replace(/\n/g, ' ')
  const id = text.search(/@\s?[a-z]/i)
  const owner = /@\s?[a-z][a-z0-9\s]*\(([^)]*)/i.exec(text)?.[1] ?? ''
  const parts = id < 0 ? pieces(text) : [...pieces(owner), ...pieces(text.slice(0, id)).slice(0, -1)]
  return (parts.find(looksLikeName) ?? UPI_ID.exec(raw.replace(/\n/g, ''))?.[0] ?? '').slice(0, 60)
}

const letters = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '')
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
  const near = [...refs].filter((ref) => daysApart(ref, draft.date) <= 3)
  const text = cells.map(spaced).join(' | ')
  return { id, date: draft.date, side: draft.side, paise: draft.paise, refs: near.length ? near : [...refs], text, payer: guessPayer(cells.join(' | ')), balance: draft.balance }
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
  const unreadRefs: string[] = []
  const skip = (cells: string[]) => {
    unread++
    unreadRefs.push(...cells.flatMap((value) => extractRefs(spaced(value))))
  }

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
        if (!closed) skip(cells)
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
        side = amount.side ?? (/^\W*(cr|credit|c)\b/i.test(mark) ? 'credit' : /^\W*(dr|debit|d)\b|refund|revers|charge ?back/i.test(mark) ? 'debit' : sideFromWords(words))
      }
    }
    open = true
    if (!paise) {
      open = false
      if (/\d{12}/.test(words)) skip(cells)
      continue
    }
    if (FAILED.test(cell(cells, columns.status))) {
      open = false
      continue
    }
    drafts.push({ date: date.iso, side, paise, balance: parseAmount(cell(cells, columns.balance))?.paise ?? null, cells: texts })
  }
  return { drafts, unread, unreadRefs }
}

function readLoose(grid: Grid, today: string) {
  const drafts: Draft[] = []
  let unread = 0
  const unreadRefs: string[] = []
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
      unreadRefs.push(...refs)
      continue
    }
    if (!refs.length && !date) continue
    const balance = amounts.length > 1 ? amounts.at(-1)!.paise : null
    drafts.push({ date, side: amount.side ?? sideFromWords(words), paise: amount.paise, balance, cells: rest })
  }
  return { drafts, unread, unreadRefs }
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
  const [first, last] = [rows.find((row) => row.date)?.date ?? '', rows.findLast((row) => row.date)?.date ?? '']
  const changed = (way: typeof forward) => way.fixes.filter(([row]) => row.side !== 'unknown').length
  const newestFirst = backward.ok - forward.ok || first.localeCompare(last) || changed(forward) - changed(backward)
  const best = newestFirst > 0 ? backward : forward
  if (best.ok >= best.checked * 0.6) for (const [row, side] of best.fixes) row.side = side
  return { checked: best.checked, ok: best.ok }
}

function datesIn(line: string, today: string) {
  const dates: string[] = []
  for (let i = 0; i < line.length; i++) {
    if (!/[\da-z]/i.test(line[i]!) || /[\da-z]/i.test(line[i - 1] ?? '')) continue
    const found = findDate(line.slice(i), today)
    if (!found || found.partial) continue
    dates.push(found.iso)
    i += found.length - 1
  }
  return dates
}

function periodOf(preamble: Grid, today: string) {
  let end: string | null = null
  const starts: string[] = []
  for (const cells of preamble) {
    const line = cells.map(spaced).filter(Boolean).join(' ')
    const labelled = /\b(?:end date|to date|date to)\b\W*(.*)$/i.exec(line)
    const range = /\b(?:to|till|until|upto|up to)\b\s*:?\s*(.*)$/i.exec(line.replace(/^.*?\b(from|period|between|statement)\b/i, ''))
    const between = /\bbetween\b.*?\band\b\s*(.*)$/i.exec(line)
    const dash = /\d{2}\s*[-–—]\s+([\da-z].*)$/i.exec(line)
    const start = /\b(?:start date|from date|date from|from)\b\W*(.*)$/i.exec(line)
    const begun = start ? findDate(start[1]!, today) : null
    if (begun && !begun.partial) starts.push(begun.iso)
    for (const tail of [labelled?.[1], range?.[1], between?.[1], dash?.[1]]) {
      const date = tail ? findDate(tail, today) : null
      if (!date) continue
      if (!date.partial && date.iso <= today && (!end || date.iso > end)) end = date.iso
      const dates = datesIn(line, today)
      const before = date.partial ? undefined : dates[dates.lastIndexOf(date.iso) - 1]
      if (before) starts.push(before)
      break
    }
  }
  return { starts, end }
}

function withoutRepeats(drafts: Draft[]) {
  const seen = new Set<string>()
  return drafts.filter((draft) => {
    const text = letters(draft.cells.join(' '))
    if (draft.balance === null && !/\d{12}/.test(text)) return true
    const key = [draft.date, draft.side, draft.paise, draft.balance, text].join('~')
    return !seen.has(key) && seen.add(key)
  })
}

function withoutConstants(rows: Row[]) {
  const times = new Map<string, number>()
  for (const ref of rows.flatMap((row) => row.refs)) times.set(ref, (times.get(ref) ?? 0) + 1)
  return rows.map((row) => {
    const own = row.refs.filter((ref) => times.get(ref)! < 3)
    return own.length ? { ...row, refs: own } : row
  })
}

export function readGrid(grid: Grid, today: string, unsure = false): Statement {
  const header = findHeader(grid)
  const { drafts: all, unread, unreadRefs } = header ? readTable(grid, header, today) : readLoose(grid, today)
  const drafts = withoutRepeats(all)
  const balance = checkBalances(drafts)
  const sidesKnown = drafts.some((draft) => draft.side !== 'unknown')
  if (!drafts.some((draft) => draft.side === 'credit')) for (const draft of drafts) if (draft.side === 'unknown') draft.side = 'credit'
  const rows = withoutConstants(drafts.map(toRow))
  const { starts, end } = header ? periodOf(grid.slice(0, header.index), today) : { starts: [], end: null }
  const { from, to } = datesOf(rows)
  const coveredTo = end && (!to || end > to) ? end : to
  const start = starts.filter((day) => from && day <= from).sort().at(-1)
  const complete = from && coveredTo ? [{ from: start ?? addDays(from, 1), to: addDays(coveredTo, -1) }].filter((span) => span.from <= span.to) : []
  return { rows, from: start ?? from, to, coveredTo, complete, sidesKnown, balance, unread, unreadRefs, unsure }
}

function datesOf(rows: Row[]) {
  const dates = rows.flatMap((row) => (row.date ? [row.date] : [])).sort()
  return { from: dates[0] ?? null, to: dates.at(-1) ?? null }
}

function joinSpans(spans: Span[]) {
  const joined: Span[] = []
  for (const span of [...spans].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = joined.at(-1)
    if (last && span.from <= addDays(last.to, 1)) last.to = span.to > last.to ? span.to : last.to
    else joined.push({ ...span })
  }
  return joined
}

export function longestGap(parts: Statement[]) {
  const spans = parts.flatMap((part) => (part.from && part.coveredTo ? [{ from: part.from, to: part.coveredTo }] : [])).sort((a, b) => a.from.localeCompare(b.from))
  let end = spans[0]?.to ?? ''
  let gap: { from: string; to: string; days: number } | null = null
  for (const span of spans.slice(1)) {
    const days = daysBetween(end, span.from) - 1
    if (days > (gap?.days ?? 7)) gap = { from: addDays(end, 1), to: addDays(span.from, -1), days }
    if (span.to > end) end = span.to
  }
  return gap
}

function samePayment(a: Row, b: Row) {
  if (a.paise !== b.paise || (a.side !== b.side && a.side !== 'unknown' && b.side !== 'unknown')) return false
  if (a.refs.length && b.refs.length) {
    return a.refs.some((ref) => b.refs.includes(ref)) && (!a.date || !b.date || Math.abs(daysBetween(a.date, b.date)) <= 3)
  }
  if (a.date !== b.date) return false
  return a.balance !== null && b.balance !== null ? a.balance === b.balance : letters(a.text) === letters(b.text)
}

const joinRows = (a: Row, b: Row): Row => ({
  ...a,
  date: a.date ?? b.date,
  side: a.side === 'unknown' ? b.side : a.side,
  refs: [...new Set([...a.refs, ...b.refs])],
  text: a.refs.length && letters(a.text) !== letters(b.text) ? `${a.text} | ${b.text}` : a.text,
  payer: a.payer || b.payer,
  balance: a.balance ?? b.balance,
})

export function mergeStatements(parts: Statement[]): Statement {
  if (parts.length === 1) return parts[0]!
  const rows: Row[] = []
  const known = new Map<string, Set<number>>()
  const places = (row: Row) => [...row.refs, `${row.date}~${row.paise}`]
  for (const part of parts) {
    const before = rows.length
    const taken = new Set<number>()
    for (const row of part.rows) {
      const twin = places(row).flatMap((place) => [...(known.get(place) ?? [])]).find((i) => i < before && !taken.has(i) && samePayment(rows[i]!, row))
      const at = twin ?? rows.length
      taken.add(at)
      rows[at] = twin === undefined ? row : joinRows(rows[twin]!, row)
      for (const place of places(rows[at]!)) known.set(place, (known.get(place) ?? new Set()).add(at))
    }
  }
  const total = (pick: (part: Statement) => number) => parts.reduce((sum, part) => sum + pick(part), 0)
  const days = (pick: (part: Statement) => string | null) => parts.flatMap((part) => pick(part) ?? []).sort()
  return {
    rows: rows.map((row, id) => ({ ...row, id })),
    from: days((part) => part.from)[0] ?? null,
    to: days((part) => part.to).at(-1) ?? null,
    coveredTo: days((part) => part.coveredTo).at(-1) ?? null,
    complete: joinSpans(parts.flatMap((part) => part.complete ?? [])),
    sidesKnown: parts.every((part) => part.sidesKnown),
    balance: { checked: total((part) => part.balance.checked), ok: total((part) => part.balance.ok) },
    unread: total((part) => part.unread),
    unreadRefs: parts.flatMap((part) => part.unreadRefs ?? []),
    unsure: parts.some((part) => part.unsure),
  }
}
