import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import * as xlsx from 'xlsx'
import { describe, expect, test } from 'vitest'
import { readStatement, type Readers } from '../../shared/engine/files.ts'
import type { Statement } from '../../shared/engine/statement.ts'
import { payments, type Payment } from './bank.ts'
import { hdfc, PDF_LAYOUTS, type PdfLayout } from './layouts.ts'
import { linesPdf } from './pdf.ts'

const TODAY = '2026-12-31'
const readers: Readers = { pdf: async () => pdfjs as never, sheet: async () => xlsx }
const read = (data: Uint8Array, password?: string) => readStatement(data, readers, TODAY, password)

const seen = (statement: Statement) => statement.rows.map((r) => [r.date, r.side, r.paise, r.refs.join('+')].join(' '))
const wanted = (list: Payment[]) => list.map((p) => [p.date, p.side, p.paise, p.ref].join(' '))

const letters = (text: string) => text.toUpperCase().replace(/[^A-Z]/g, '')

function payerMatches(layout: PdfLayout, got: string, want: string) {
  if (!layout.payer) return true
  return layout.payer === 'full' ? letters(got) === letters(want) : letters(want).startsWith(letters(got).slice(0, 5))
}

describe('PDF statements', () => {
  test.each(PDF_LAYOUTS)('$name', async (layout) => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const list = payments(seed * 23, seed * 101)
      const statement = await read(await layout.make(list))
      const want = layout.newestFirst ? list.toReversed() : list
      expect(seen(statement), `seed ${seed}`).toEqual(wanted(want))
      expect(statement.unread).toBe(0)
      expect(statement.coveredTo).toBe('2026-12-30')
      if (!layout.noBalance) expect(statement.balance).toEqual({ checked: list.length - 1, ok: list.length - 1 })
      const wrong = statement.rows.filter((row, i) => !payerMatches(layout, row.payer, want[i]!.name)).map((row) => `${row.payer} <- ${row.text}`)
      expect(wrong).toEqual([])
    }
  })

  test('a password is asked for, a wrong one is refused, the right one opens the file', async () => {
    const list = payments(20, 22)
    const locked = await hdfc(list, { password: 'ORGA0112' })
    await expect(read(locked)).rejects.toMatchObject({ kind: 'password' })
    await expect(read(locked, 'nope')).rejects.toMatchObject({ kind: 'wrong-password' })
    expect(seen(await read(locked, 'ORGA0112'))).toEqual(wanted(list))
  })

  test('a scanned page is explained, not shown as empty', async () => {
    await expect(read(await linesPdf([]))).rejects.toMatchObject({ kind: 'scan' })
  })
})
