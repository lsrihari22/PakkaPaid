import { addDays, detectOrder, findDate } from './dates.ts'
import { parseAmount } from './money.ts'
import { daysApart, extractRefs, refDate } from './refs.ts'
import { readHeader, roleOf, type Columns, type Grid } from './statement.ts'

export interface Word {
  text: string
  x: number
  y: number
  w: number
  h: number
}

interface Cell {
  text: string
  x0: number
  x1: number
}

interface Line {
  y: number
  h: number
  cells: Cell[]
}

interface Header {
  cells: Cell[]
  columns: Columns
  score: number
  lines: number
}

function splitWide(word: Word): Word[] {
  if (!/\S\s{2,}\S/.test(word.text)) return [word]
  const unit = word.w / word.text.length
  return [...word.text.matchAll(/\S+(?:\s\S+)*/g)].map((m) => ({
    ...word,
    text: m[0],
    x: word.x + m.index * unit,
    w: m[0].length * unit,
  }))
}

function toLines(words: Word[]): Line[] {
  const rows: { y: number; h: number; words: Word[] }[] = []
  for (const word of words.flatMap(splitWide).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.findLast((r) => Math.abs(r.y - word.y) <= Math.max(1.5, 0.35 * Math.min(r.h, word.h)))
    if (row) {
      row.words.push(word)
      row.h = Math.max(row.h, word.h)
    } else rows.push({ y: word.y, h: word.h, words: [word] })
  }
  return rows
    .map(({ y, h, words: list }) => {
      const cells: Cell[] = []
      let space = false
      for (const word of list.sort((a, b) => a.x - b.x)) {
        const last = cells.at(-1)
        if (!word.text.trim()) {
          space ||= last !== undefined && word.w <= 0.8 * h
          continue
        }
        const gap = last ? word.x - last.x1 : Infinity
        const touching = gap <= 0.12 * h
        if (last && (touching || gap <= 0.4 * h || (space && gap <= 0.9 * h))) {
          last.text += (touching && !space ? '' : ' ') + word.text.trim()
          last.x1 = Math.max(last.x1, word.x + word.w)
        } else cells.push({ text: word.text.trim(), x0: word.x, x1: word.x + word.w })
        space = /\s$/.test(word.text)
      }
      return { y, h, cells }
    })
    .filter((line) => line.cells.length)
    .sort((a, b) => a.y - b.y)
}

const overlap = (a: Cell, b: Cell) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)

function stack(lines: Line[]): Cell[] {
  const base = lines.reduce((best, line) => (line.cells.length > best.cells.length ? line : best))
  const cells = base.cells.map((cell) => ({ ...cell, parts: [{ y: base.y, text: cell.text }] }))
  for (const line of lines) {
    if (line === base) continue
    for (const cell of line.cells) {
      const home = cells.reduce((best, other) => (overlap(cell, other) > overlap(cell, best) ? other : best))
      if (overlap(cell, home) > 0) {
        home.parts.push({ y: line.y, text: cell.text })
        home.x0 = Math.min(home.x0, cell.x0)
        home.x1 = Math.max(home.x1, cell.x1)
      } else cells.push({ ...cell, parts: [{ y: line.y, text: cell.text }] })
    }
  }
  return cells
    .map(({ parts, x0, x1 }) => ({ x0, x1, text: parts.sort((a, b) => a.y - b.y).map((p) => p.text).join(' ') }))
    .sort((a, b) => a.x0 - b.x0)
}

const HEADING_WORDS =
  /^(?:[^a-z0-9]*(?:inr|rs|no|nos|number|num|date|dt|amount|amt|balance|withdrawals?|deposits?|dr|cr|debits?|credits?|details?|remarks?|id|type|br|branch|code|time|ref|reference|cheque|chq|value|txn|tran|transaction|and|of|in|rupees|description|narration|particulars?|mode|status|account|utr|rrn|upi|instrument|closing|post|posting|entry|init|serial|sl|sr|srl|running|available|ledger|money|out|paid|received|name|party|payee|payer|customer|beneficiary|remitter|channel))+[^a-z0-9]*$/i

const isHeading = (line: Line) => line.cells.every((cell) => HEADING_WORDS.test(cell.text) || !/[\p{L}\d]/u.test(cell.text))

function headerAt(lines: Line[], index: number): Header | null {
  let best: Header | null = null
  for (let count = 1; count <= 4 && index + count <= lines.length; count++) {
    const group = lines.slice(index, index + count)
    const last = group.at(-1)!
    if (count > 1 && last.y - group.at(-2)!.y > 2.2 * last.h) break
    if (count > 1 && last.cells.some((cell) => findDate(cell.text, '2099-12-31') || /\d\.\d{2}\b/.test(cell.text))) break
    const cells = stack(group)
    const found = readHeader(cells.map((cell) => cell.text))
    if (found && found.score >= 3 && (count === 1 || isHeading(last))) best = { cells, ...found, lines: count }
  }
  return best
}

function findHeaders(lines: Line[]) {
  const found: { index: number; header: Header }[] = []
  for (let i = 0; i < lines.length; i++) {
    const header = headerAt(lines, i)
    if (!header) continue
    const later = i + 1 < lines.length && header.lines > 1 ? headerAt(lines, i + 1) : null
    if (later && later.score > header.score) continue
    found.push({ index: i, header })
    i += header.lines - 1
  }
  return found
}

interface Placed {
  line: Line
  cells: string[]
  anchor: boolean
  ending: boolean
  text: boolean
  amounts: number
}

const ENDING =
  /^\W*(total|grand total|transaction total|opening balance|closing balance|statement summary|end of statement|page\s*\d+|page no|this is a (computer|system)|\*+ ?end|generated on|registered office|legends?|note\s*:)\b/i

const MONEY_AT_START = /^([+-]?\s?(?:₹|rs\.?|inr)?\s?\d[\d,]*\.\d{2}(?:\s?\(?(?:cr|dr)\)?)?)\s+(?=\S)/i
const MONEY_AT_END = /\s([+-]?\s?(?:₹|rs\.?|inr)?\s?\d[\d,]*\.\d{2}(?:\s?\(?(?:cr|dr)\)?)?)$/i

function splitMoney(cell: Cell, from: number): Cell[] {
  if (cell.x1 < from || parseAmount(cell.text)) return [cell]
  const unit = (cell.x1 - cell.x0) / cell.text.length
  const part = (start: number, end: number): Cell => {
    const raw = cell.text.slice(start, end)
    const lead = raw.length - raw.trimStart().length
    return { text: raw.trim(), x0: cell.x0 + (start + lead) * unit, x1: cell.x0 + (start + raw.trimEnd().length) * unit }
  }
  const first = MONEY_AT_START.exec(cell.text)
  if (first) return [part(0, first[1]!.length), ...splitMoney(part(first[0].length, cell.text.length), from)]
  const last = MONEY_AT_END.exec(cell.text)
  if (last) return [...splitMoney(part(0, last.index), from), part(last.index, cell.text.length)]
  return [cell]
}

const TIME_ONLY = /^\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:[ap]\.?m\.?)?$/i

function place(line: Line, header: Header, today: string): Placed {
  const { columns } = header
  const titles = header.cells
  const spare = titles.length
  const cells = Array<string>(titles.length + 1).fill('')
  const put = (index: number, text: string) => {
    cells[index] = cells[index] ? `${cells[index]} ${text}` : text
  }
  const moneyColumns = [columns.credit, columns.debit, columns.amount, columns.balance].filter((i) => i >= 0)
  const textColumns = titles.flatMap((title, i) => {
    const role = roleOf(title.text)
    return role === null || role === 'text' ? [i] : []
  })
  const firstMoney = Math.min(...moneyColumns.map((i) => titles[i]!.x0))
  const nearest = (cell: Cell, options: number[]) =>
    options.reduce((best, i) => {
      const [a, b] = [overlap(cell, titles[i]!), overlap(cell, titles[best]!)]
      if (a !== b) return a > b ? i : best
      return Math.abs(titles[i]!.x1 - cell.x1) < Math.abs(titles[best]!.x1 - cell.x1) ? i : best
    })
  const textColumn = (cell: Cell) => {
    const covered = textColumns.filter((i) => overlap(cell, titles[i]!) >= Math.min(titles[i]!.x1 - titles[i]!.x0, cell.x1 - cell.x0) / 2)
    return covered.length ? Math.min(...covered) : nearest(cell, textColumns)
  }
  let anchor = false

  line.cells.flatMap((cell) => splitMoney(cell, firstMoney - 12)).forEach((cell, position) => {
    let { text } = cell
    if (TIME_ONLY.test(text) && overlap(cell, titles[columns.date]!) > -12) return
    const dateColumns = [columns.date, columns.valueDate].filter((i, at, all) => i >= 0 && all.indexOf(i) === at)
    const dated = findDate(text, today)
    if (dated && dateColumns.length) {
      const column = nearest(cell, dateColumns)
      const title = titles[column]!
      const close = overlap(cell, title) > -18 || position <= 1
      if (close && !(column === columns.date && cells[columns.date])) {
        put(column, text.slice(0, dated.length).trim())
        if (column === columns.date) anchor = true
        text = text.slice(dated.length).trim()
        if (!text) return
      }
    }
    if (parseAmount(text) && moneyColumns.length && cell.x1 > firstMoney - 12) {
      const column = nearest(cell, moneyColumns)
      if (!cells[column]) return put(column, text)
    }
    const side = columns.side
    if (side >= 0 && /^\(?(cr|dr|credit|debit|c|d)\.?\)?$/i.test(text) && overlap(cell, titles[side]!) > -12) return put(side, text)
    if (columns.status >= 0 && overlap(cell, titles[columns.status]!) > 0) return put(columns.status, text)
    if (/^\d{4}$/.test(text) && overlap(cell, titles[columns.date]!) > 0 && !anchor) return put(columns.date, text)
    put(textColumns.length ? textColumn(cell) : spare, text)
  })
  const whole = line.cells.map((cell) => cell.text).join(' ')
  const amounts = [columns.credit, columns.debit, columns.amount].filter((i) => i >= 0 && (parseAmount(cells[i]!)?.paise ?? 0) > 0).length
  return { line, cells, anchor, ending: ENDING.test(whole), text: [...textColumns, spare].some((i) => cells[i]), amounts }
}

function merge(group: Placed[], anchor: Placed): string[] {
  const cells = anchor.cells.map(() => '')
  for (const part of group) {
    part.cells.forEach((text, i) => {
      if (text) cells[i] = cells[i] ? `${cells[i]}\n${text}` : text
    })
  }
  return cells
}

function byGaps(rows: Placed[]): Placed[][] | null {
  const gaps = rows.slice(1).map((row, i) => row.line.y - rows[i]!.line.y)
  const steps = [...new Set(gaps.map((gap) => Math.round(gap * 2) / 2))].sort((a, b) => b - a)
  for (const step of [Infinity, ...steps]) {
    const groups: Placed[][] = [[rows[0]!]]
    rows.slice(1).forEach((row, i) => {
      if (gaps[i]! >= step - 0.3) groups.push([row])
      else groups.at(-1)!.push(row)
    })
    if (groups.every((group) => group.filter((row) => row.anchor).length <= 1)) return groups
  }
  return null
}

const hasAnchor = (group: Placed[]) => group.some((row) => row.anchor)
const spoken = (row: Placed) => row.text && !row.ending

function numbersIn(group: Placed[]) {
  const found = new Map<string, number>()
  group[0]!.cells.forEach((_, i) => {
    const parts = group.flatMap((row) => (row.ending || !row.cells[i] ? [] : [row.cells[i]!]))
    const texts = [parts.join(' '), parts.join('')]
    for (const ref of new Set(texts.flatMap(extractRefs))) {
      found.set(ref, (found.get(ref) ?? 0) + Math.max(...texts.map((text) => text.split(ref).length - 1)))
    }
  })
  return found
}

const OPENING = /^\W*(upi(?!\W*(?:\d|ref|id|txn|transaction))\w*|neft|imps|rtgs|n?ach|ecs|atm|pos|dep|wdl|by|to|cash|chq|transfer|trf|received|paid|sent|money|mob|int|interest|bil|mmt)\b/i

function measure(rows: Placed[], dateOf: (anchor: Placed) => string | null) {
  const anchors = rows.flatMap((row, i) => (row.anchor ? [i] : []))
  const dates = anchors.map((i) => dateOf(rows[i]!))
  const running = (count: (row: Placed) => number) => {
    const sums = [0]
    for (const row of rows) sums.push(sums.at(-1)! + count(row))
    return (from: number, to: number) => sums[to]! - sums[from]!
  }
  const lines = running((row) => (spoken(row) ? 1 : 0))
  const amounts = running((row) => (row.ending && !row.anchor ? 0 : row.amounts))
  const known = new Map<number, Map<string, number>>()
  const numbers = (from: number, to: number) => {
    const key = from * (rows.length + 1) + to
    if (!known.has(key)) known.set(key, from < to ? numbersIn(rows.slice(from, to)) : new Map())
    return known.get(key)!
  }
  const days = dates.filter((date) => date !== null).sort()
  const [first, last] = [days[0] ?? null, days.at(-1) ?? null]
  const all = new Set(rows.flatMap((_, i) => [...numbers(i, Math.min(rows.length, i + 3)).keys()]))
  const during = [...all].filter((ref) => {
    const made = last && refDate(ref, last)
    return made && first && made >= addDays(first, -3) && made <= addDays(last, 3)
  })
  const dated = during.length >= all.size * 0.3
  const gain = (ref: string, i: number) => (dated ? Math.max(0, 1 - 0.1 * daysApart(ref, dates[i]!)) : 1)
  const counting = (i: number, from: number, to: number) =>
    [...numbers(from, to)].filter(([ref]) => !dated || daysApart(ref, dates[i]!) <= 3)
  return {
    anchors,
    lines,
    given: (groups: Placed[][]) => {
      let from = 0
      return groups.flatMap((group) => {
        from += group.length
        return hasAnchor(group) ? [counting(anchors.findLastIndex((at) => at < from), from - group.length, from).map(([ref]) => ref).sort().join()] : []
      })
    },
    group: (i: number, from: number, to: number) => {
      const refs = counting(i, from, to)
      const number = refs.length === 1 ? gain(refs[0]![0], i) + (refs[0]![1] > 1 ? 0.1 : 0) : refs.length ? -1 : 0
      const money = amounts(from, to)
      const text = rows.slice(from, to).find(spoken)?.cells.filter((cell) => /[a-z]{2}/i.test(cell)) ?? []
      return number + (money === 1 ? 1 : money ? -1 : 0) + (text.some((cell) => OPENING.test(cell)) ? 0.01 : 0)
    },
    shared: (i: number, cut: number, to: number) => {
      if (!i) return 0
      const mine = numbers(cut, to)
      return counting(i - 1, i > 1 ? anchors[i - 2]! + 1 : 0, cut).reduce((sum, [ref]) => sum + (mine.has(ref) ? Math.min(gain(ref, i - 1), gain(ref, i)) : 0), 0)
    },
  }
}

type Measure = ReturnType<typeof measure>
type Style = 'gaps' | 'below' | 'above' | 'around'
const STYLES: Style[] = ['gaps', 'below', 'above', 'around']

interface Choice {
  groups: Placed[][]
  score: number
  given: string[]
}

interface Cut {
  at: number
  score: number
  back: Cut | null
}

function cutByGaps(rows: Placed[], opening: boolean, { group, shared, lines, given }: Measure): Choice | null {
  const groups = byGaps(rows)
  if (!groups) return null
  let [score, from, i] = [0, 0, 0]
  groups.forEach((part, position) => {
    const to = from + part.length
    if (hasAnchor(part)) {
      score += group(i, from, to) - shared(i, from, to)
      i++
    } else if (position || opening) score -= 0.2 * lines(from, to)
    from = to
  })
  return { groups, score, given: given(groups) }
}

function cutByStyle(rows: Placed[], style: Style, opening: boolean, { anchors, group, shared, lines, given }: Measure): Choice {
  const uneven = (from: number, anchor: number, to: number) => {
    const [above, below] = [lines(from, anchor), lines(anchor + 1, to)]
    return style === 'below' ? above : style === 'above' ? below : Math.abs(above - below)
  }
  const lost = opening || style === 'above' ? 0.2 : 0.05
  let cuts: Cut[] = Array.from({ length: anchors[0]! + 1 }, (_, at) => ({ at, score: -lost * lines(0, at), back: null }))
  anchors.forEach((anchor, i) => {
    const next: Cut[] = []
    for (let to = anchor + 1; to <= (anchors[i + 1] ?? rows.length); to++) {
      let best: Cut | null = null
      for (const cut of cuts) {
        const score = cut.score + group(i, cut.at, to) - shared(i, cut.at, to) - 0.05 * uneven(cut.at, anchor, to)
        if (score > (best?.score ?? -Infinity)) best = { at: to, score, back: cut }
      }
      next.push(best!)
    }
    cuts = next
  })
  const ended = cuts.map((cut) => ({ cut, score: cut.score - 0.2 * lines(cut.at, rows.length) }))
  const { cut, score } = ended.reduce((best, option) => (option.score >= best.score ? option : best))
  const places: number[] = []
  for (let at: Cut | null = cut; at; at = at.back) places.unshift(at.at)
  const groups = [0, ...places].map((from, i) => rows.slice(from, places[i])).filter((group) => group.length)
  return { groups, score, given: given(groups) }
}

function choices(rows: Placed[], column: number, opening: boolean, today: string): Record<Style, Choice | null> {
  const order = detectOrder(rows.map((row) => (row.anchor ? row.cells[column]! : '')))
  const how = measure(rows, (anchor) => findDate(anchor.cells[column]!, today, order)?.iso ?? null)
  return {
    gaps: cutByGaps(rows, opening, how),
    below: cutByStyle(rows, 'below', opening, how),
    above: cutByStyle(rows, 'above', opening, how),
    around: cutByStyle(rows, 'around', opening, how),
  }
}

export function pagesToGrid(pages: Word[][], today: string): { grid: Grid; unsure: boolean } {
  const allLines = pages.map(toLines)
  const headers = allLines.map(findHeaders)
  const best = headers.flat().reduce<Header | null>((top, { header }) => (header.score > (top?.score ?? 0) ? header : top), null)
  if (!best) return { grid: looseGrid(allLines.flat(), today), unsure: false }

  const grid: Grid = []
  const parts: (string[][] | { rows: Placed[]; options: Record<Style, Choice | null> })[] = []
  let current: Header | null = null
  let opening = true
  allLines.forEach((lines, page) => {
    const starts = headers[page]!.filter(({ header }) => header.score >= best.score - 1)
    const sections: { header: Header; lines: Line[] }[] = []
    if (current) sections.push({ header: current, lines: lines.slice(0, starts[0]?.index ?? lines.length) })
    else {
      const first = starts[0]
      parts.push(lines.slice(0, first?.index ?? lines.length).map((line) => line.cells.map((cell) => cell.text)))
      if (first) parts.push([first.header.cells.map((cell) => cell.text)])
    }
    starts.forEach(({ index, header }, i) => {
      current = header
      sections.push({ header, lines: lines.slice(index + header.lines, starts[i + 1]?.index ?? lines.length) })
    })
    for (const { header, lines: body } of sections) {
      const rows = body.map((line) => place(line, header, today))
      if (!rows.some((row) => row.anchor)) {
        parts.push(rows.filter((row) => !row.ending).slice(0, 4).map((row) => row.cells))
        continue
      }
      parts.push({ rows, options: choices(rows, header.columns.date, opening, today) })
      opening = false
    }
  })
  const sections = parts.flatMap((part) => ('options' in part ? [part.options] : []))
  const total = (style: Style) =>
    sections.reduce((sum, options) => sum + (options[style]?.score ?? Math.max(...STYLES.map((other) => options[other]?.score ?? -Infinity))), 0)
  const ranked = STYLES.map((style) => ({ style, score: total(style) })).sort((a, b) => b.score - a.score)
  const pick = (options: Record<Style, Choice | null>, wanted: Style) => options[wanted] ?? options[ranked.find(({ style }) => options[style])!.style]!
  const unsure = ranked.slice(1).some(({ style, score }) => {
    if (ranked[0]!.score - score > 0.3) return false
    return sections.some((options) => pick(options, ranked[0]!.style).given.some((refs, i) => refs !== pick(options, style).given[i]))
  })
  for (const part of parts) {
    if (!('options' in part)) {
      grid.push(...part)
      continue
    }
    const { style } = ranked.find((option) => part.options[option.style])!
    part.options[style]!.groups.forEach((group, i) => {
      const anchor = group.find((row) => row.anchor)
      if (anchor) grid.push(merge(group.filter((row) => !row.ending || row.anchor), anchor))
      else if (i === 0 && style !== 'above') grid.push(...group.filter((row) => !row.ending).map((row) => row.cells))
    })
  }
  return { grid, unsure }
}

function looseGrid(lines: Line[], today: string): Grid {
  const grid: Grid = []
  for (const line of lines) {
    const texts = line.cells.map((cell) => cell.text)
    if (texts.slice(0, 3).some((text) => findDate(text, today)) || !grid.length) grid.push(texts)
    else grid.at(-1)!.push(...texts)
  }
  return grid
}
