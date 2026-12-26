import type { Grid } from './statement.ts'

function delimiterOf(text: string) {
  const sample = text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 60)
  const count = (mark: string) => sample.filter((line) => line.split(mark).length > 2).length
  return ['\t', ',', ';', '|'].reduce((best, mark) => (count(mark) > count(best) ? mark : best), ',')
}

const unwrap = (cell: string) => {
  const value = cell.trim()
  const formula = /^="(.*)"$/.exec(value)
  return formula ? formula[1]! : value.replace(/^'(?=[\w+\-₹=@])/, '').replace(/'$/, (mark) => (value.startsWith("'") ? '' : mark))
}

export function parseCsv(input: string): Grid {
  const text = input.replace(/^\uFEFF/, '')
  const mark = delimiterOf(text)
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
