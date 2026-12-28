import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import * as xlsx from 'xlsx'
import { describe, expect, test } from 'vitest'
import { readStatement, type Readers } from '../../shared/engine/files.ts'
import { match } from '../../shared/engine/match.ts'
import { mergeStatements } from '../../shared/engine/statement.ts'
import { payments } from './bank.ts'
import { PDF_LAYOUTS } from './layouts.ts'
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

  test('the same payments from any two kinds of files are counted once', async () => {
    const list = payments(48, 12).filter((p) => p.side === 'credit')
    const [first, second] = [list.slice(0, 26), list.slice(12)]
    const layouts = [...PDF_LAYOUTS, ...SHEET_LAYOUTS]
    const both: Readers = { pdf: async () => pdfjs as never, sheet: async () => xlsx }
    const readAll = (part: typeof list) => Promise.all(layouts.map(async (layout) => readStatement(await layout.make(part), both, TODAY)))
    const [early, late] = await Promise.all([readAll(first), readAll(second)])
    const want = list.map((p) => `${p.ref} ${p.paise}`).sort()
    early.forEach((a, i) =>
      late.forEach((b, j) => {
        const { rows } = mergeStatements([a, b])
        expect(rows.map((row) => `${row.refs.find((ref) => list.some((p) => p.ref === ref))} ${row.paise}`).sort(), `${layouts[i]!.name} + ${layouts[j]!.name}`).toEqual(want)
      }),
    )
  })

  test('a number shared by two people stays shared when the payment is in two files', async () => {
    const bank = await read(text('Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n20/12/26,UPI-ASHA RAO-asha@okaxis-635412345678-UPI,,500.00,10500.00'))
    const app = await read(text('Date,Description,Transaction ID,Amount,Type\n20 Dec 2026,Received from ASHA RAO,635412345678,500.00,Credit'))
    const claims = ['Asha Rao', 'Copy Cat'].map((name) => ({ id: name, name, due: 50_000, refs: ['635412345678'] }))
    expect(match(claims, mergeStatements([bank, app]), [], TODAY).results.map((r) => r.verdict)).toEqual(['reused', 'reused'])
  })

  test('two real payments of the same amount on the same day both count, also in two files', async () => {
    const lines = ['Date,Details,Debit,Credit,Balance', '20/12/2026,BY TRANSFER RAVI,,500.00,1500.00', '20/12/2026,BY TRANSFER RAVI,,500.00,2000.00']
    const whole = await read(text(lines.join('\n')))
    const again = await read(text(lines.join('\n').replaceAll('TRANSFER RAVI', 'TRF  RAVI ')))
    expect(mergeStatements([whole, again]).rows).toHaveLength(2)
    expect(mergeStatements([await read(text(lines.slice(0, 2).join('\n'))), whole]).rows).toHaveLength(2)
  })

  test('lines pasted twice count once, but two entries with their own balance both count', async () => {
    const line = '20/12/2026\tUPI/CR/635412345678/RAHUL KUMAR/SBIN\t500.00'
    const next = '21/12/2026\tUPI/CR/635512345678/PRIYA SHARMA/SBIN\t500.00'
    expect((await read(text([line, next, line].join('\n')))).rows.map((r) => r.refs[0])).toEqual(['635412345678', '635512345678'])
    expect((await read(text([`${line}\t1,500.00`, `${next}\t2,000.00`, `${line}\t1,500.00`].join('\n')))).rows).toHaveLength(2)
    expect((await read(text([`${line}\t1,500.00`, `${line}\t2,000.00`].join('\n')))).rows).toHaveLength(2)
    expect((await read(text(`Date,Details,Debit,Credit\n20/12/2026,UPI/635412345678/A,,500\n20/12/2026,UPI/635412345678/A,500,`))).rows.map((r) => r.side)).toEqual(['credit', 'debit'])
  })

  test('a number that repeats in another month is a different payment', async () => {
    const line = (date: string) => text(`Date,Details,Debit,Credit,Balance\n${date},NEFT FROM 912010056789 RAVI,,500.00,`)
    expect(mergeStatements([await read(line('05/11/2026')), await read(line('05/12/2026'))]).rows).toHaveLength(2)
  })

  test('newest first, everybody paid the same: all of it is still income', async () => {
    const lines = ['13/12/2026,UPI/634700000003/SNEHA,500.00,2500.00', '12/12/2026,UPI/634600000002/PRIYA,500.00,2000.00', '12/12/2026,UPI/634600000001/RAHUL,500.00,1500.00']
    const statement = await read(text(['Date,Details,Amount,Balance', ...lines].join('\n')))
    expect(statement.rows.map((r) => r.side)).toEqual(['credit', 'credit', 'unknown'])
  })

  test('refunds in a payment app report are money going out', async () => {
    const statement = await read(text(
      'Merchant ID,Transaction Date,Transaction Type,Transaction UTR,Total Transaction Amount,Transaction Status\nM1,2026-12-05 10:22:11,PAYMENT,633900000001,500.00,COMPLETED\nM1,2026-12-06 10:22:11,REFUND,634000000002,500.00,COMPLETED',
    ))
    expect(statement.rows.map((r) => r.side)).toEqual(['credit', 'debit'])
  })

  test('a line without a readable amount is counted and its number is kept', async () => {
    const statement = await read(text('Date,Details,Debit,Credit,Balance\n01/12/2026,UPI/CR/633500000001/A,,500/-,10500.00\n05/12/2026,UPI/CR/633900000002/B,,five hundred,11000.00'))
    expect(statement.rows.map((r) => r.paise)).toEqual([50_000])
    expect([statement.unread, statement.unreadRefs]).toEqual([1, ['633900000002']])
  })

  test('every sheet of a workbook with payments is read', async () => {
    const book = xlsx.utils.book_new()
    const sheet = (rows: unknown[][]) => xlsx.utils.aoa_to_sheet([['Date', 'Details', 'Debit', 'Credit', 'Balance'], ...rows])
    xlsx.utils.book_append_sheet(book, sheet([['01/12/2026', 'UPI/CR/633500000001/ASHA', '', 500, 1500], ['02/12/2026', 'UPI/CR/633600000002/RAVI', '', 500, 2000]]), 'Savings')
    xlsx.utils.book_append_sheet(book, sheet([['11/12/2026', 'UPI/CR/634500000003/MEGHA', '', 500, 900]]), 'Current')
    xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['Notes'], ['nothing here']]), 'Notes')
    const statement = await read(new Uint8Array(xlsx.write(book, { type: 'array', bookType: 'xlsx' })))
    expect(statement.rows.map((r) => r.refs[0])).toEqual(['633500000001', '633600000002', '634500000003'])
  })

  test('the days between two statements are not covered', async () => {
    const part = (day: string, ref: string) => read(text(`Date,Details,Debit,Credit,Balance\n0${day}/12/2026,UPI/CR/${ref}/A,,500.00,10500.00\n0${Number(day) + 2}/12/2026,UPI/CR/${ref.slice(0, 11)}9/B,,500.00,11000.00`))
    const both = mergeStatements([await part('1', '633500000001'), await part('6', '634000000002')])
    expect(both.complete).toEqual([{ from: '2026-12-02', to: '2026-12-02' }, { from: '2026-12-07', to: '2026-12-07' }])
  })

  test('a number that the bank prints on every line is not a payment number', async () => {
    const rows = ['633500000001', '633600000002', '633700000003'].map((ref, i) => `0${i + 1}/12/2026,DEP TFR UPI/CR/${ref}/A 0097693162095 AT 04897 CAMPUS,,500.00,${i + 2}000.00`)
    expect((await read(text(['Date,Details,Debit,Credit,Balance', ...rows].join('\n')))).rows.map((r) => r.refs)).toEqual([['633500000001'], ['633600000002'], ['633700000003']])
  })

  test('a payment number that others wrote into their notes is still found', async () => {
    const [real, x, y] = ['634612345678', '634600000009', '634600000010']
    const rows = [`UPI-RAHUL KUMAR-${real},,500.00,1500.00`, `UPI-X-${x}-${real},,1.00,1501.00`, `UPI-X-${y}-${real},,1.00,1502.00`]
    expect((await read(text(['Date,Details,Debit,Credit,Balance', ...rows.map((row) => `12/12/2026,${row}`)].join('\n')))).rows.map((r) => r.refs)).toEqual([[real], [x], [y]])
  })

  test('files that are not statements are refused with a reason', async () => {
    await expect(read(text(''))).rejects.toMatchObject({ kind: 'empty' })
    await expect(read(text('hello, this is a letter\nno payments here'))).rejects.toMatchObject({ kind: 'unreadable' })
    await expect(read(new Uint8Array([1, 2, 3, 0, 0, 5]))).rejects.toMatchObject({ kind: 'unreadable' })
  })
})
