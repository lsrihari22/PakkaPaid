import * as xlsx from 'xlsx'
import { describe, expect, test } from 'vitest'
import { readStatement, type Readers } from '../../shared/engine/files.ts'
import { mergeStatements } from '../../shared/engine/statement.ts'
import { payments } from './bank.ts'
import { SHEET_LAYOUTS } from './sheets.ts'

const TODAY = '2026-12-31'
const readers: Readers = { pdf: async () => Promise.reject(new Error('not a pdf')), sheet: async () => xlsx }
const read = (data: Uint8Array) => readStatement(data, readers, TODAY)
const text = (value: string) => new TextEncoder().encode(value)

describe('spreadsheet statements', () => {
  test.each(SHEET_LAYOUTS)('$name', async (layout) => {
    for (const seed of [1, 2, 3, 4]) {
      const list = payments(seed * 31, seed * 77).filter((p) => !layout.creditsOnly || p.side === 'credit')
      const statement = await read(layout.make(list))
      const want = layout.newestFirst ? list.toReversed() : list
      expect(statement.rows.map((r) => [r.date, r.side === 'unknown' ? 'credit' : r.side, r.paise, r.refs.join('+')].join(' '))).toEqual(
        want.map((p) => [p.date, p.side, p.paise, p.ref].join(' ')),
      )
      expect(statement.unread).toBe(0)
      if (layout.period) expect(statement.coveredTo).toBe('2026-12-30')
      if (!layout.noBalance) expect(statement.balance).toEqual({ checked: list.length - 1, ok: list.length - 1 })
    }
  })

  test('the running balance corrects swapped credit and debit columns', async () => {
    const statement = await read(
      text('Date,Details,Debit,Credit,Balance\n01/12/2026,UPI/633500000001/A,,100.00,1100.00\n02/12/2026,UPI/633600000002/B,50.00,,1150.00\n03/12/2026,UPI/633700000003/C,,20.00,1130.00\n04/12/2026,UPI/633800000004/D,30.00,,1160.00'),
    )
    expect(statement.rows.map((r) => r.side)).toEqual(['credit', 'credit', 'debit', 'credit'])
  })

  test('text pasted without headings', async () => {
    const statement = await read(
      text('01/12/2026\tUPI/CR/633500000001/RAHUL KUMAR/SBIN\t500.00\t10,500.00\n02/12/2026\tUPI/DR/633600000002/CANTEEN/HDFC\t60.00\t10,440.00\n'),
    )
    expect(statement.rows.map((r) => [r.date, r.side, r.paise, r.refs[0], r.payer])).toEqual([
      ['2026-12-01', 'credit', 50000, '633500000001', 'RAHUL KUMAR'],
      ['2026-12-02', 'debit', 6000, '633600000002', 'CANTEEN'],
    ])
  })

  test('American style dates are recognised when a day above 12 gives them away', async () => {
    const statement = await read(text('Date,Details,Amount\n12/05/2026,UPI 633900000001 credited,100.00\n12/25/2026,UPI 635900000002 credited,100.00'))
    expect(statement.rows.map((r) => r.date)).toEqual(['2026-12-05', '2026-12-25'])
  })

  test('two overlapping statements are joined without counting a payment twice', async () => {
    const layout = SHEET_LAYOUTS[0]!
    const list = payments(60, 5)
    const [first, second] = await Promise.all([read(layout.make(list.slice(0, 40))), read(layout.make(list.slice(25)))])
    const all = mergeStatements([first, second])
    expect(all.rows.map((r) => r.refs[0])).toEqual(list.map((p) => p.ref))
  })

  test('files that are not statements are refused with a reason', async () => {
    await expect(read(text(''))).rejects.toMatchObject({ kind: 'empty' })
    await expect(read(text('hello, this is a letter\nno payments here'))).rejects.toMatchObject({ kind: 'unreadable' })
    await expect(read(new Uint8Array([1, 2, 3, 0, 0, 5]))).rejects.toMatchObject({ kind: 'unreadable' })
  })
})
