import { findDate } from './dates.ts'
import { parseAmount } from './money.ts'
import { extractRefs } from './refs.ts'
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
  /^(?:[^a-z0-9]*(?:inr|rs|no|nos|number|num|date|dt|amount|amt|balance|withdrawals?|deposits?|dr|cr|debits?|credits?|details?|remarks?|id|type|br|branch|code|time|ref|reference|cheque|chq|value|txn|tran|transaction|and|of|in|rupees|description|narration|particulars|mode|status|account|utr|rrn|upi|instrument|closing|post))+[^a-z0-9]*$/i

const isHeading = (line: Line) => line.cells.every((cell) => HEADING_WORDS.test(cell.text))

function headerAt(lines: Line[], index: number): Header | null {
  let best: Header | null = null
  for (let count = 1; count <= 4 && index + count <= lines.length; count++) {
    const group = lines.slice(index, index + count)
    const last = group.at(-1)!
    if (count > 1 && last.y - group.at(-2)!.y > 2.2 * last.h) break
    if (count > 1 && last.cells.some((cell) => findDate(cell.text, '2099-12-31') || /\d\.\d{2}\b/.test(cell.text))) break
    const cells = stack(group)
    const found = readHeader(cells.map((cell) => cell.text))
    if (found && found.score >= 3 && (found.score > (best?.score ?? 0) || isHeading(last))) best = { cells, ...found, lines: count }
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
  return { line, cells, anchor, ending: ENDING.test(whole), text: [...textColumns, spare].some((i) => cells[i]) }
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

function byStyle(rows: Placed[], above: boolean): Placed[][] {
  const groups: Placed[][] = []
  let waiting: Placed[] = []
  for (const row of rows) {
    if (row.anchor) {
      groups.push([...waiting, row])
      waiting = []
    } else if (row.ending) waiting = []
    else if (above) waiting.push(row)
    else if (groups.length) groups.at(-1)!.push(row)
    else groups.push([row])
  }
  return groups
}

const hasAnchor = (group: Placed[]) => group.some((row) => row.anchor)

function refsIn(group: Placed[]) {
  const width = group[0]!.cells.length
  const refs = new Set<string>()
  for (let i = 0; i < width; i++) {
    const parts = group.map((row) => row.cells[i]!).filter(Boolean)
    for (const ref of [...extractRefs(parts.join(' ')), ...extractRefs(parts.join(''))]) refs.add(ref)
  }
  return refs.size
}

function lostLines(groups: Placed[][], continued: boolean) {
  return groups
    .filter((group, i) => !hasAnchor(group) && !(continued && i === 0))
    .flat()
    .filter((row) => row.text && !row.ending).length
}

function chooseGroups(rows: Placed[], hint: boolean | null) {
  const first = rows.findIndex((row) => row.anchor)
  const last = rows.findLastIndex((row) => row.anchor)
  const spoken = (list: Placed[]) => list.some((row) => row.text && !row.ending)
  const [before, after] = [spoken(rows.slice(0, first)), spoken(rows.slice(last + 1))]
  const above = hint ?? (before === after ? null : before)
  const options = [
    { groups: byGaps(rows), above: null },
    { groups: byStyle(rows, above ?? false), above: above ?? false },
    { groups: byStyle(rows, !(above ?? false)), above: !(above ?? false) },
  ]
  let best: { groups: Placed[][]; above: boolean | null; score: number } | null = null
  for (const option of options) {
    if (!option.groups) continue
    const continued = option.above === false || (option.above === null && above !== true)
    const right = option.groups.filter((group) => hasAnchor(group) && refsIn(group) === 1).length
    const mixed = option.groups.filter((group) => refsIn(group) > 1).length
    const score = right - mixed - 0.2 * lostLines(option.groups, continued)
    if (score > (best?.score ?? -Infinity)) best = { groups: option.groups, above: option.above, score }
  }
  return { groups: best!.groups, above: best!.above ?? above }
}

export function pagesToGrid(pages: Word[][], today: string): Grid {
  const allLines = pages.map(toLines)
  const headers = allLines.map(findHeaders)
  const best = headers.flat().reduce<Header | null>((top, { header }) => (header.score > (top?.score ?? 0) ? header : top), null)
  if (!best) return looseGrid(allLines.flat(), today)

  const grid: Grid = []
  let current: Header | null = null
  let above: boolean | null = null
  allLines.forEach((lines, page) => {
    const starts = headers[page]!.filter(({ header }) => header.score >= best.score - 1)
    let from = 0
    const sections: { header: Header; lines: Line[] }[] = []
    if (!current) {
      const first = starts[0]
      grid.push(...lines.slice(0, first?.index ?? lines.length).map((line) => line.cells.map((cell) => cell.text)))
      if (!first) return
      grid.push(first.header.cells.map((cell) => cell.text))
    } else {
      sections.push({ header: current, lines: lines.slice(0, starts[0]?.index ?? lines.length) })
    }
    starts.forEach(({ index, header }, i) => {
      current = header
      from = index + header.lines
      sections.push({ header, lines: lines.slice(from, starts[i + 1]?.index ?? lines.length) })
    })
    for (const section of sections) {
      const rows = section.lines.map((line) => place(line, section.header, today))
      if (!rows.some((row) => row.anchor)) {
        if (rows.length && grid.length && !above) grid.push(...rows.filter((r) => !r.ending).slice(0, 4).map((r) => r.cells))
        continue
      }
      const chosen = chooseGroups(rows, above)
      above = chosen.above
      chosen.groups.forEach((group, i) => {
        const anchor = group.find((row) => row.anchor)
        if (anchor) grid.push(merge(group.filter((row) => !row.ending || row.anchor), anchor))
        else if (i === 0 && !above) grid.push(...group.filter((r) => !r.ending).map((r) => r.cells))
      })
    }
  })
  return grid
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
