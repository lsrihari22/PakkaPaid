import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import * as xlsx from 'xlsx'
import { describe, expect, test } from 'vitest'
import { readStatement, type Readers } from '../../shared/engine/files.ts'
import type { Statement } from '../../shared/engine/statement.ts'
import { payments, random, type Payment } from './bank.ts'
import { hdfc, PDF_LAYOUTS, PLACED_LAYOUTS, type PdfLayout } from './layouts.ts'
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

  test.each(PLACED_LAYOUTS)('numbers stay with their payment: $name', async ({ make }) => {
    for (const seed of [1, 2, 3]) {
      const list = payments(seed * 19, seed * 211)
      const r = random(seed)
      const plain = new Set(list.flatMap((_, i) => (r.chance(0.3) ? [i] : [])))
      const statement = await read(await make(list, (i) => plain.has(i)))
      expect(seen(statement), `seed ${seed}`).toEqual(list.map((p, i) => [p.date, p.side, p.paise, plain.has(i) ? '' : p.ref].join(' ')))
      expect([statement.unread, statement.unsure]).toEqual([0, false])
    }
  })

  test('text above the first date is not read as part of the headings', async () => {
    const lines = [
      '   Date            Transaction                                   Amount       Closing balance',
      '                   NEFT CR-HDFC0000001-ACME EVENTS PRIVATE',
      '   Dec 03, 2026    5                                             + 1,500.00   47,829.00',
      '                   ACH D- INSURANCE COMPANY OF INDIA-8881234',
      '   Dec 15, 2026    5                                             + 499.00     48,328.00',
      '                   ROHAN DAS UPI/634955991204',
      '   Dec 15, 2026    5                                             + 500.00     48,828.00',
    ]
    const statement = await read(await linesPdf(lines))
    expect(seen(statement)).toEqual(['2026-12-03 credit 150000 ', '2026-12-15 credit 49900 ', '2026-12-15 credit 50000 634955991204'])
  })

  test('a file that can be read in two ways says so, unless the numbers tell their day', async () => {
    const lines = (refs: string[]) => [
      '   Date            Particulars                 Amount       Balance',
      '   01/12/2026                                  500.00       1,500.00',
      `                   GIVEN BY RAVI ${refs[0]}`,
      '   02/12/2026                                  700.00       2,200.00',
      `                   GIVEN BY MEERA ${refs[1]}`,
      '   03/12/2026                                  900.00       3,100.00',
    ]
    expect((await read(await linesPdf(lines(['900000000002', '900000000003'])))).unsure).toBe(true)
    const below = await read(await linesPdf(lines(['633500000002', '633600000003'])))
    expect([below.unsure, below.rows.map((row) => row.refs)]).toEqual([false, [['633500000002'], ['633600000003'], []]])
    const above = await read(await linesPdf(lines(['633600000002', '633700000003'])))
    expect([above.unsure, above.rows.map((row) => row.refs)]).toEqual([false, [[], ['633600000002'], ['633700000003']]])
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
