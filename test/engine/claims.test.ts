import { describe, expect, test } from 'vitest'
import { amountIn, readForm, toClaims } from '../../shared/engine/claims.ts'
import { parseCsv, toCsv } from '../../shared/engine/csv.ts'

const TODAY = '2026-12-20'
const read = (text: string) => readForm(parseCsv(text), TODAY)

describe('reading a form export', () => {
  test('a Google Form with the usual questions', () => {
    const sheet = read(
      [
        'Timestamp,Email Address,Full Name,College Name,WhatsApp Number,Which pass?,UPI Transaction ID / UTR Number,Payment screenshot',
        '2026/12/12 10:22:11 am GMT+5:30,rahul@example.com,Rahul Kumar,IIIT,9876543210,Single - ₹500,634612345678,https://drive.google.com/open?id=1',
        '2026/12/13 1:05:00 pm GMT+5:30,priya@example.com,Priya Sharma,NIT,9876500000,Duo - ₹900,T2612131022119876543210,https://drive.google.com/open?id=2',
      ].join('\n'),
    )
    const { name, ref, amount, time, contact } = sheet.guess
    expect([name, ref, amount, time, contact].map((i) => sheet.titles[i])).toEqual([
      'Full Name', 'UPI Transaction ID / UTR Number', 'Which pass?', 'Timestamp', 'WhatsApp Number',
    ])
    const { claims } = toClaims(sheet, sheet.guess, null, TODAY)
    expect(claims.map((c) => [c.name, c.due, c.refs, c.problem, c.on])).toEqual([
      ['Rahul Kumar', 50_000, ['634612345678'], null, '2026-12-12'],
      ['Priya Sharma', 90_000, [], 'phonepe', '2026-12-13'],
    ])
  })

  test('one price for everybody, dates written day first, a repeated answer counted once', () => {
    const sheet = read(
      'Timestamp\tName\tUTR\n13/12/2026 10:22:11\tRahul\t634612345678\n13/12/2026 10:25:00\trahul \t6346 1234 5678\n02/12/2026 09:00:00\tPriya\t633612345678',
    )
    expect(sheet.guess.amount).toBe(-1)
    const { claims, repeated } = toClaims(sheet, sheet.guess, 30_000, TODAY)
    expect(claims.map((c) => [c.name, c.due, c.on])).toEqual([['Rahul', 30_000, '2026-12-13'], ['Priya', 30_000, '2026-12-02']])
    expect(repeated).toBe(1)
  })

  test('a table without titles still finds the number and the name', () => {
    const sheet = read('Rahul Kumar,634612345678,500\nPriya Sharma,634699990000,500\nImran Khan,634688880000,500')
    expect(sheet.titles[sheet.guess.ref]).toBe('Column 2')
    expect(sheet.titles[sheet.guess.name]).toBe('Column 1')
    expect(sheet.body).toHaveLength(3)
  })

  test('numbers shortened by Excel are reported, not matched', () => {
    const sheet = read('Name,UTR,Amount\nRahul,6.34612E+11,500')
    expect(toClaims(sheet, sheet.guess, null, TODAY).claims[0]).toMatchObject({ refs: [], problem: 'excel' })
  })

  test('amounts inside answers', () => {
    expect(['500', '₹1,500', 'Rs. 299/-', 'Early bird (₹250)', '300/-', 'Team of 4 - Rs 1200', 'free', ''].map(amountIn)).toEqual([
      50_000, 150_000, 29_900, 25_000, 30_000, 120_000, null, null,
    ])
  })
})

describe('csv', () => {
  test('quotes, line breaks inside a cell and semicolons', () => {
    expect(parseCsv('a;b;c\n"x;1";"say ""hi""";"two\nlines"\n')).toEqual([['a', 'b', 'c'], ['x;1', 'say "hi"', 'two\nlines']])
  })

  test('a name that looks like a formula cannot run in Excel', () => {
    const out = toCsv([['=HYPERLINK("http://x")', '+91 98765', 5]])
    expect(out).toContain(`"'=HYPERLINK(""http://x"")"`)
    expect(out).toContain(`'+91 98765`)
    expect(parseCsv(out)).toEqual([['=HYPERLINK("http://x")', '+91 98765', '5']])
  })
})
