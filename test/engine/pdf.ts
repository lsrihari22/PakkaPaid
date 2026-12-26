import PDFDocument from 'pdfkit'

export interface Column {
  title: string | string[]
  width: number
  align?: 'left' | 'right' | 'center'
  titleAlign?: 'left' | 'right' | 'center'
  noWrap?: boolean
}

export interface Look {
  columns: Column[]
  before?: string[]
  after?: string[]
  size?: number
  leading?: number
  gap?: number
  valign?: 'top' | 'middle' | 'bottom'
  repeatHeader?: boolean
  font?: string
  landscape?: boolean
  footer?: string
  password?: string
  breakWords?: boolean
  splitRows?: boolean
}

type Doc = InstanceType<typeof PDFDocument>

function wrap(doc: Doc, text: string, width: number, breakWords: boolean) {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const piece of breakWords ? paragraph : paragraph.split(/(?<=[ ])/)) {
      if (line && doc.widthOfString(line + piece) > width) {
        lines.push(line.trimEnd())
        line = piece.trimStart()
      } else line += piece
    }
    lines.push(line.trimEnd())
  }
  return lines
}

const place = (doc: Doc, text: string, x: number, y: number, width: number, align = 'left') => {
  if (!text) return
  const free = width - doc.widthOfString(text)
  doc.text(text, x + (align === 'right' ? free : align === 'center' ? free / 2 : 0), y, { lineBreak: false })
}

export function finish(doc: Doc) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const parts: Buffer[] = []
    doc.on('data', (part: Buffer) => parts.push(part))
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(parts))))
    doc.on('error', reject)
    doc.end()
  })
}

export function tablePdf(rows: string[][], look: Look): Promise<Uint8Array> {
  const { columns, size = 8, leading = size * 1.25, gap = 5, valign = 'top', repeatHeader = true, breakWords = true } = look
  const doc = new PDFDocument({
    size: 'A4', layout: look.landscape ? 'landscape' : 'portrait', margin: 0, compress: true,
    ...(look.password ? { userPassword: look.password, ownerPassword: `${look.password}-owner`, pdfVersion: '1.7' as const } : {}),
  })
  doc.font(look.font ?? 'Helvetica').fontSize(size)
  const left = 28
  const bottom = doc.page.height - 50
  const starts = columns.map((_, i) => left + columns.slice(0, i).reduce((sum, c) => sum + c.width, 0))
  let y = 40

  const header = () => {
    const titles = columns.map((c) => [c.title].flat())
    const tall = Math.max(...titles.map((t) => t.length))
    titles.forEach((lines, i) =>
      lines.forEach((line, n) => place(doc, line, starts[i]! + 2, y + n * leading, columns[i]!.width - 4, columns[i]!.titleAlign ?? columns[i]!.align)),
    )
    y += tall * leading + gap
  }

  const nextPage = () => {
    if (look.footer) place(doc, look.footer, left, doc.page.height - 30, 500)
    doc.addPage()
    doc.font(look.font ?? 'Helvetica').fontSize(size)
    y = 40
    if (repeatHeader) header()
  }

  for (const line of look.before ?? []) {
    place(doc, line, left, y, 500)
    y += leading * 1.2
  }
  y += leading
  header()

  for (const row of rows) {
    const cells = row.map((text, i) => (columns[i]!.noWrap ? [text] : wrap(doc, text, columns[i]!.width - 4, breakWords)))
    const tall = Math.max(...cells.map((lines) => lines.length))
    if (look.splitRows) {
      for (let n = 0; n < tall; n++) {
        if (y + leading > bottom) nextPage()
        cells.forEach((lines, i) => place(doc, lines[n] ?? '', starts[i]! + 2, y, columns[i]!.width - 4, columns[i]!.align))
        y += leading
      }
      y += gap
      continue
    }
    if (y + tall * leading > bottom) nextPage()
    cells.forEach((lines, i) => {
      const spare = tall - lines.length
      const shift = valign === 'top' ? 0 : valign === 'bottom' ? spare : spare / 2
      lines.forEach((line, n) => place(doc, line, starts[i]! + 2, y + (n + shift) * leading, columns[i]!.width - 4, columns[i]!.align))
    })
    y += tall * leading + gap
  }
  y += leading
  for (const line of look.after ?? []) {
    if (y > bottom) {
      doc.addPage()
      doc.font(look.font ?? 'Helvetica').fontSize(size)
      y = 40
    }
    place(doc, line, left, y, 500)
    y += leading * 1.2
  }
  return finish(doc)
}

export function linesPdf(lines: string[], size = 7) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0 })
  doc.font('Courier').fontSize(size)
  let y = 30
  for (const line of lines) {
    if (y > doc.page.height - 30) {
      doc.addPage()
      doc.font('Courier').fontSize(size)
      y = 30
    }
    if (line) doc.text(line, 20, y, { lineBreak: false })
    y += size * 1.3
  }
  return finish(doc)
}
