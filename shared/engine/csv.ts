import type { Grid } from './statement.ts'

const THOUSANDS = /(?<![\d.,])\d{1,3}(?:,\d{2,3})+(?=\.\d|[^\d,]|$)/g
const HELD = '\u0001'
const hold = (text: string) => text.replace(THOUSANDS, (amount) => amount.replaceAll(',', HELD))

function sameWidth(lines: string[]) {
  const widths = new Map<number, number>()
  for (const line of lines) widths.set(line.split(',').length, (widths.get(line.split(',').length) ?? 0) + 1)
  return Math.max(...widths.values())
}

function prepare(text: string): { text: string; mark: string } {
  const sample = text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 60)
  const held = sample.map((line) => hold(line.replace(/"[^"]*"/g, '')))
  const count = (mark: string) => held.filter((line) => line.split(mark).length > 2).length
  const mark = ['\t', ',', ';', '|'].reduce((best, one) => (count(one) > count(best) ? one : best), ',')
  if (mark !== ',' || !text.includes('"')) {
    const split = held.some((line) => line.includes(','))
    if (mark === ',' && !count(',') && !split) return { text: hold(text).replace(/[^\S\r\n]{2,}/g, '\t'), mark: '\t' }
    if (mark === ',' && sameWidth(held) > sameWidth(sample)) return { text: hold(text), mark }
  }
  return { text, mark }
}

const unwrap = (cell: string) => {
  const value = cell.replaceAll(HELD, ',').trim()
  const formula = /^="(.*)"$/.exec(value)
  return formula ? formula[1]! : value.replace(/^'(?=[\w+\-₹=@])/, '').replace(/'$/, (mark) => (value.startsWith("'") ? '' : mark))
}

export function parseCsv(input: string): Grid {
  const { text, mark } = prepare(input.replace(/^\uFEFF/, '').replaceAll(HELD, ''))
  const grid: Grid = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && (cell === '' || cell === '=')) {
      quoted = true
      if (cell === '=') cell = ''
    } else if (c === mark) {
      row.push(unwrap(cell))
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(unwrap(cell))
      if (row.some(Boolean)) grid.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  row.push(unwrap(cell))
  if (row.some(Boolean)) grid.push(row)
  return grid
}

function safeCell(value: string | number) {
  const text = String(value)
  const guarded = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\r\n]/.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded
}

export const toCsv = (rows: (string | number)[][]) => `\uFEFF${rows.map((row) => row.map(safeCell).join(',')).join('\r\n')}\r\n`
