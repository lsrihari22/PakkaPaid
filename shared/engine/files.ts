import { parseCsv } from './csv.ts'
import { pagesToGrid, type Word } from './layout.ts'
import { hasHeader, mergeStatements, readGrid, type Grid, type Statement } from './statement.ts'

export class FileProblem extends Error {
  constructor(
    readonly kind: 'password' | 'wrong-password' | 'scan' | 'excel-password' | 'unreadable' | 'empty',
    message: string,
  ) {
    super(message)
  }
}

type PdfModule = Pick<typeof import('pdfjs-dist'), 'getDocument'>
type SheetModule = Pick<typeof import('xlsx'), 'read' | 'utils'>

export interface Readers {
  pdf: () => Promise<PdfModule>
  sheet: () => Promise<SheetModule>
}

const startsWith = (data: Uint8Array, bytes: number[]) => bytes.every((byte, i) => data[i] === byte)
const isPdf = (data: Uint8Array) => new TextDecoder('latin1').decode(data.subarray(0, 1024)).includes('%PDF-')

export async function pdfPages(module: PdfModule, data: Uint8Array, password?: string): Promise<Word[][]> {
  const task = module.getDocument({ data: data.slice(), password, isEvalSupported: false, useSystemFonts: false, verbosity: 0 } as never)
  let doc
  try {
    doc = await task.promise
  } catch (error) {
    const { name, code } = error as { name?: string; code?: number }
    if (name === 'PasswordException') {
      throw code === 2
        ? new FileProblem('wrong-password', 'That password did not open the file. Banks usually explain it in the email or on the download page.')
        : new FileProblem('password', 'This statement is locked with a password.')
    }
    throw new FileProblem('unreadable', 'This PDF could not be opened. Download it again from your bank, or try the Excel or CSV version.')
  }
  try {
    const pages: Word[][] = []
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number)
      const [a, b, c, d, e, f] = page.getViewport({ scale: 1 }).transform as [number, number, number, number, number, number]
      const { items } = await page.getTextContent()
      const words: Word[] = []
      for (const item of items) {
        if (!('str' in item) || !item.str) continue
        const [ta, tb, tc, td, te, tf] = item.transform as [number, number, number, number, number, number]
        const along = [a * ta + c * tb, b * ta + d * tb] as const
        if (Math.abs(along[1]) > Math.abs(along[0])) continue
        words.push({
          text: item.str,
          x: a * te + c * tf + e,
          y: b * te + d * tf + f,
          w: item.width,
          h: Math.hypot(a * tc + c * td, b * tc + d * td) || item.height || 8,
        })
      }
      pages.push(words)
      page.cleanup()
    }
    return pages
  } finally {
    await task.destroy()
  }
}

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ')
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)
  return String(value).trim()
}

export function sheetGrids(module: SheetModule, data: Uint8Array): Grid[] {
  let book
  try {
    book = module.read(data, { type: 'array', cellDates: true, UTC: true, dense: true, raw: true } as never)
  } catch (error) {
    if (/password|encrypt/i.test((error as Error).message)) {
      throw new FileProblem('excel-password', 'This Excel file has a password. Open it, save a copy without the password, and use the copy. Or use the PDF.')
    }
    throw new FileProblem('unreadable', 'This Excel file could not be opened. Try the CSV or PDF version.')
  }
  return book.SheetNames.map((name) =>
    module.utils
      .sheet_to_json<unknown[]>(book.Sheets[name]!, { header: 1, raw: true, defval: '', blankrows: false, UTC: true } as never)
      .map((row) => row.map(cellText)),
  )
}

const ZIP = [0x50, 0x4b, 0x03, 0x04]
const OLE = [0xd0, 0xcf, 0x11, 0xe0]

function decodeText(data: Uint8Array) {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('windows-1252').decode(data)
  }
}

export async function readGrids(data: Uint8Array, readers: Readers, today: string, password?: string): Promise<Grid[]> {
  return (await readTables(data, readers, today, password)).map(({ grid }) => grid)
}

async function readTables(data: Uint8Array, readers: Readers, today: string, password?: string): Promise<{ grid: Grid; unsure: boolean }[]> {
  const sure = (grids: Grid[]) => grids.map((grid) => ({ grid, unsure: false }))
  if (!data.length) throw new FileProblem('empty', 'This file is empty.')
  if (isPdf(data)) {
    const pages = await pdfPages(await readers.pdf(), data, password)
    if (pages.every((words) => !words.some((word) => word.text.trim()))) {
      throw new FileProblem('scan', 'This PDF is a picture, so there is no text to read. Download the statement from net banking or your bank app instead of scanning it.')
    }
    return [pagesToGrid(pages, today)]
  }
  if (startsWith(data, ZIP) || startsWith(data, OLE)) return sure(sheetGrids(await readers.sheet(), data))
  const text = decodeText(data)
  if (/^\s*<(html|table|!doctype|\?xml|meta|style|head|div)/i.test(text.slice(0, 500))) return sure(sheetGrids(await readers.sheet(), data))
  if (/[\u0000-\u0008\u000e-\u001a]/.test(text.slice(0, 4000))) {
    throw new FileProblem('unreadable', 'This kind of file is not supported. Use PDF, Excel or CSV.')
  }
  return sure([parseCsv(text)])
}

export async function readStatement(data: Uint8Array, readers: Readers, today: string, password?: string): Promise<Statement> {
  const read = (await readTables(data, readers, today, password))
    .map(({ grid, unsure }) => ({ table: hasHeader(grid), statement: readGrid(grid, today, unsure) }))
    .filter(({ statement }) => statement.rows.length)
  if (!read.length) {
    throw new FileProblem('unreadable', 'No payments were found in this file. Check that it is the account statement, or try another format such as Excel or CSV.')
  }
  const tables = read.filter(({ table }) => table)
  return mergeStatements((tables.length ? tables : read).map(({ statement }) => statement))
}
