import { describe, expect, test } from 'vitest'
import { addDays } from '../../shared/engine/dates.ts'
import { evidenceOf, match, sameName, type Claim, type Result } from '../../shared/engine/match.ts'
import { counted, extractRefs, nearestTo, readRefs, refDate, refDistance } from '../../shared/engine/refs.ts'
import type { Row, Statement } from '../../shared/engine/statement.ts'
import { explain } from '../../shared/engine/words.ts'
import { payments, random, upiRef } from './bank.ts'

const TODAY = '2026-12-20'

type Line = [date: string, paise: number, ref: string | null, payer?: string, side?: 'credit' | 'debit', text?: string]

function statement(lines: Line[], coveredTo = '2026-12-14'): Statement {
  const rows: Row[] = lines.map(([date, paise, ref, payer = '', side = 'credit', text], id) => ({
    id, date, side, paise, refs: ref ? [ref] : [], payer, text: text ?? `UPI/${ref ?? ''}/${payer}`, balance: null,
  }))
  return { rows, from: '2026-12-01', to: coveredTo, coveredTo, sidesKnown: true, balance: { checked: 0, ok: 0 }, unread: 0 }
}

const claim = (id: string, refs: string[], change: Partial<Claim> = {}): Claim => ({ id, name: id, due: 50_000, refs, on: '2026-12-12', ...change })
const one = (claims: Claim[], s: Statement, used?: Parameters<typeof match>[2]) =>
  Object.fromEntries(match(claims, s, used, TODAY).results.map((r) => [r.id, r])) as Record<string, Result>

const A = '634612345678'
const B = '634699990000'

describe('who paid', () => {
  test('the number and the amount are both there', () => {
    const r = one([claim('Rahul', [A])], statement([['2026-12-12', 50_000, A, 'RAHUL KUMAR']])).Rahul!
    expect(r).toMatchObject({ verdict: 'paid', paid: 50_000, extra: 0, rows: [0] })
  })

  test('paid less, paid more, paid in two parts', () => {
    const s = statement([['2026-12-12', 30_000, A], ['2026-12-12', 60_000, B], ['2026-12-12', 20_000, '634611110000'], ['2026-12-13', 30_000, '634722220000']])
    const r = one([claim('less', [A]), claim('more', [B]), claim('parts', ['634611110000', '634722220000'])], s)
    expect(r.less).toMatchObject({ verdict: 'short', paid: 30_000 })
    expect(r.more).toMatchObject({ verdict: 'paid', extra: 10_000 })
    expect(r.parts).toMatchObject({ verdict: 'paid', paid: 50_000 })
  })

  test('two people give the same payment: nobody is confirmed, and the real payer is pointed out', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUM']])
    const r = one([claim('a', [A], { name: 'Rahul Kumar' }), claim('b', [A], { name: 'Aman Verma' })], s)
    expect(r.a).toMatchObject({ verdict: 'reused', owner: 'a', sharedWith: ['b'] })
    expect(r.b).toMatchObject({ verdict: 'reused', owner: 'a', sharedWith: ['a'] })
  })

  test('one payment that covers two friends confirms both', () => {
    const r = one([claim('a', [A]), claim('b', [A])], statement([['2026-12-12', 100_000, A]]))
    expect([r.a!.verdict, r.b!.verdict]).toEqual(['paid', 'paid'])
    expect(r.a!.sharedWith).toEqual(['b'])
  })

  test('somebody who gives everybody’s numbers does not hide the real payers', () => {
    const third = '634700001111'
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUMAR'], ['2026-12-12', 50_000, B, 'PRIYA SHA'], ['2026-12-12', 50_000, third, 'RAMESH IYER']])
    const claims = [
      claim('rahul', [A], { name: 'Rahul Kumar' }), claim('priya', [B], { name: 'Priya Sharma' }), claim('meera', [third], { name: 'Meera Rao', payer: 'Ramesh Iyer' }),
      claim('greedy', [A, B, third], { name: 'Aman Verma' }),
    ]
    const r = one(claims, s)
    expect(Object.values(r).map((x) => [x.verdict, x.owner])).toEqual([['reused', 'rahul'], ['reused', 'priya'], ['reused', 'meera'], ['reused', 'rahul']])
  })

  test('a copied payer name does not take the payment away from the person with that name', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUMAR']])
    const r = one([claim('real', [A], { name: 'Rahul Kumar' }), claim('copy', [A], { name: 'Aman Verma', payer: 'Rahul Kumar' })], s)
    expect([r.real!.owner, r.copy!.owner]).toEqual(['real', 'real'])
  })

  test('money from an account with another name is pointed out', () => {
    const s = statement([
      ['2026-12-12', 50_000, A, 'PRAKASH JADHAV'], ['2026-12-12', 50_000, B, 'SURESH IYER'], ['2026-12-12', 50_000, '634700000001', 'someone@okbank'],
      ['2026-12-12', 50_000, '634700000002', 'GEETA BHAT'], ['2026-12-12', 100_000, '634700000003', 'KAVYA GOWDA'], ['2026-12-12', 50_000, '634700000004', ''],
    ])
    const r = one([
      claim('stranger', [A], { name: 'Aman Verma' }), claim('father', [B], { name: 'Meera Iyer' }), claim('no name', ['634700000001'], { name: 'Rohan Singh' }),
      claim('said so', ['634700000002'], { name: 'Dev Mathew', payer: 'Geeta Bhat' }), claim('friend', ['634700000003'], { name: 'Kavya Gowda' }),
      claim('with friend', ['634700000003'], { name: 'Tanvi Shah' }), claim('blank', ['634700000004'], { name: 'Imran Khan' }),
    ], s)
    expect(Object.values(r).every((x) => x.verdict === 'paid')).toBe(true)
    expect(Object.values(r).filter((x) => x.otherName).map((x) => x.id)).toEqual(['stranger'])
  })

  test('an old payment for something else is pointed out by its date', () => {
    const [old, parent] = [upiRef('2026-11-02', random(4)), upiRef('2026-12-08', random(5))]
    const s = { ...statement([['2026-11-02', 50_000, old, 'DEV MATHEW'], ['2026-12-08', 50_000, parent, 'MEERA IYER'], ['2026-12-12', 50_000, A, 'ROHAN SINGH']]), from: '2026-10-01' }
    const r = one([
      claim('old', [old], { name: 'Dev Mathew', since: '2026-12-10' }), claim('paid first', [parent], { name: 'Meera Iyer', since: '2026-12-12' }),
      claim('normal', [A], { name: 'Rohan Singh', since: '2026-12-10' }),
    ], s)
    expect(Object.values(r).map((x) => [x.verdict, x.early])).toEqual([['paid', 38], ['paid', null], ['paid', null]])
  })

  test('when most names do not fit, the statement shows something else, so nobody is pointed out', () => {
    const refs = Array.from({ length: 8 }, (_, i) => `63461234560${i}`)
    const s = statement(refs.map((ref) => ['2026-12-12', 50_000, ref, 'FEST FEE'] as Line))
    const r = one(refs.map((ref, i) => claim(`p${i}`, [ref], { name: `Person ${'ABCDEFGH'[i]}xyz` })), s)
    expect(Object.values(r).filter((x) => x.otherName)).toEqual([])
  })

  test('the result says so when many names do not fit', () => {
    const at = (names: string[]) => {
      const refs = names.map((_, i) => `63461234561${i}`)
      const people = ['Rahul Kumar', 'Priya Sharma', 'Dev Mathew', 'Meera Iyer', 'Kabir Nair', 'Sana Hegde']
      return match(refs.map((ref, i) => claim(people[i]!, [ref], { name: people[i]! })), statement(refs.map((ref, i) => ['2026-12-12', 50_000, ref, names[i]!] as Line)), [], '2026-12-20')
    }
    const few = at(['PRAKASH JADHAV', 'PRIYA SHARMA', 'DEV MATHEW', 'MEERA IYER', 'KABIR NAIR', 'WATER SUPPLIER'])
    expect([few.manyNames, few.results.filter((r) => r.otherName).length]).toEqual([false, 2])
    const many = at(['PRAKASH JADHAV', 'SURESH BABU', 'GEETA BHAT', 'MEERA IYER', 'KABIR NAIR', 'WATER SUPPLIER'])
    expect([many.manyNames, many.results.filter((r) => r.otherName).length]).toEqual([true, 0])
  })

  test('two people with the same number in an unreadable line are named to each other', () => {
    const C = '634511112222'
    const r = one([claim('a', [A]), claim('b', [A]), claim('c', [C])], { ...statement([['2026-12-12', 50_000, B]]), unread: 1, unreadRefs: [A, C] })
    expect([r.a, r.b, r.c].map((x) => [x!.verdict, x!.sharedWith])).toEqual([['unread', ['b']], ['unread', ['a']], ['unread', []]])
  })

  test('a payment that already confirmed somebody cannot confirm somebody else', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUMAR']])
    const r = one([claim('old', [A], { settled: true, name: 'Rahul Kumar' }), claim('new', [A])], s)
    expect(r.old).toBeUndefined()
    expect(r.new).toMatchObject({ verdict: 'reused', sharedWith: ['old'], owner: 'old' })
  })

  test('a payment used in another event is not counted again', () => {
    const r = one([claim('a', [A])], statement([['2026-12-12', 50_000, A]]), [{ ref: A, paise: 50_000, where: 'Tech fest' }])
    expect(r.a).toMatchObject({ verdict: 'reused', usedIn: ['Tech fest'] })
  })

  test('the ticket code in the payment note is enough, even without a number', () => {
    const s = statement([['2026-12-12', 50_000, B, 'RAHUL KUMAR', 'credit', `UPI/${B}/RAHUL KUMAR/PP7K\n3QXA`]])
    expect(one([claim('a', [], { codes: ['PP7K3QXA'] })], s).a).toMatchObject({ verdict: 'paid', rows: [0] })
  })

  test('an app’s own ID is found when the report contains it, and shared IDs are still noticed', () => {
    const s = statement([['2026-12-12', 50_000, B, 'RAHUL KUMAR', 'credit', `PAYMENT T2612121022119876543210 ${B}`]])
    const { appId } = readRefs('T2612121022119876543210')
    expect(one([claim('a', [], { codes: [appId!] })], s).a).toMatchObject({ verdict: 'paid', rows: [0] })
    const r = one([claim('a', [], { codes: [appId!] }), claim('b', [], { codes: [appId!] })], s)
    expect([r.a!.verdict, r.b!.verdict]).toEqual(['reused', 'reused'])
  })

  test('money that went back does not count', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL'], ['2026-12-12', 50_000, A, 'RAHUL', 'debit']])
    expect(one([claim('a', [A])], s).a).toMatchObject({ verdict: 'missing', reason: 'returned' })
  })

  test('a payment the organiser sent does not count', () => {
    const s = statement([['2026-12-12', 50_000, A, 'CANTEEN', 'debit']])
    expect(one([claim('a', [A])], s).a).toMatchObject({ verdict: 'missing', reason: 'sent' })
  })

  test('a mistyped number is offered, not confirmed', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUMAR'], ['2026-12-12', 50_000, B, 'PRIYA']])
    for (const typed of ['634612345687', '634612345670', '63461234567', '6346123456788']) {
      const { refs, loose, problem } = readRefs(typed)
      expect(one([claim('a', refs, { loose, problem })], s).a, typed).toMatchObject({ verdict: 'likely', suggestion: { row: 0, why: 'typo' } })
    }
  })

  test('without a usable number, a matching name and amount are offered', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUM'], ['2026-12-12', 70_000, B, 'PRIYA SHARMA']])
    const r = one([claim('a', [], { name: 'Rahul Kumar', problem: 'phonepe' }), claim('b', [], { name: 'Priya Sharma' })], s)
    expect(r.a).toMatchObject({ verdict: 'likely', suggestion: { row: 0, why: 'name' } })
    expect(r.b!.verdict).toBe('noref')
  })

  test('two people with the same name are never guessed', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUMAR']])
    const r = one([claim('a', [], { name: 'Rahul Kumar' }), claim('b', [], { name: 'Rahul Kumar' })], s)
    expect([r.a!.verdict, r.b!.verdict]).toEqual(['noref', 'noref'])
  })

  test('a payment after the end of the statement is not called missing', () => {
    const s = statement([['2026-12-12', 50_000, A]])
    const late = upiRef('2026-12-16', random(1))
    const inside = upiRef('2026-12-10', random(2))
    const r = one([claim('late', [late], { on: '2026-12-16' }), claim('fake', [inside], { on: '2026-12-16' }), claim('early', [upiRef('2026-11-20', random(3))], { on: '2026-11-20' })], s)
    expect(r.late).toMatchObject({ verdict: 'outside', outside: 'after' })
    expect(r.early).toMatchObject({ verdict: 'outside', outside: 'before' })
    expect(r.fake).toMatchObject({ verdict: 'missing', reason: null })
  })

  test('payments nobody claimed are listed', () => {
    const s = statement([['2026-12-12', 50_000, A], ['2026-12-12', 50_000, B, 'SOMEBODY'], ['2026-12-12', 900, '634600000001', 'SHOP', 'debit']])
    expect(match([claim('a', [A])], s, [], TODAY).unclaimed).toEqual([1])
  })

  test('a row without any number can be confirmed by hand once', () => {
    const s = statement([['2026-12-12', 50_000, null, 'RAHUL KUMAR']])
    const key = evidenceOf(s.rows[0]!)[0]!
    expect(one([claim('a', [], { name: 'Rahul Kumar' })], s).a!.verdict).toBe('likely')
    const r = one([claim('a', [key], { name: 'Rahul Kumar', settled: true }), claim('b', [], { name: 'Rahul Kumar' })], s)
    expect(r.b!.verdict).toBe('noref')
  })
})

describe('when the statement does not settle it', () => {
  const part = (complete: Statement['complete']): Statement => ({ ...statement([['2026-12-02', 50_000, upiRef('2026-12-02', random(7))], ['2026-12-12', 50_000, B]]), complete })

  test('a day between two statements is not called missing', () => {
    const s = part([{ from: '2026-12-01', to: '2026-12-05' }, { from: '2026-12-09', to: '2026-12-13' }])
    const r = one([claim('gap', [upiRef('2026-12-07', random(1))], { on: '2026-12-08' }), claim('fake', [upiRef('2026-12-10', random(2))], { on: '2026-12-10' })], s)
    expect(r.gap).toMatchObject({ verdict: 'outside', outside: 'gap', day: '2026-12-07' })
    expect(r.fake).toMatchObject({ verdict: 'missing' })
  })

  test('the first and the last day of a list may be cut off', () => {
    const s = part([{ from: '2026-12-02', to: '2026-12-13' }])
    const r = one([claim('first', [upiRef('2026-12-01', random(1))], { on: '2026-12-01' }), claim('last', [upiRef('2026-12-14', random(2))], { on: '2026-12-14' })], s)
    expect(r.first).toMatchObject({ verdict: 'outside', outside: 'before', day: '2026-12-01' })
    expect(r.last).toMatchObject({ verdict: 'outside', outside: 'after', day: '2026-12-14' })
  })

  test('the missing rest of a payment can be newer than the statement', () => {
    const s = statement([['2026-12-05', 30_000, A, 'VIKRAM']])
    const r = one([claim('a', [A, upiRef('2026-12-17', random(1))], { on: '2026-12-17' })], s)
    expect(r.a).toMatchObject({ verdict: 'outside', outside: 'after', paid: 30_000, due: 50_000 })
  })

  test('paying too little on the last day of the statement is not put down to a newer payment', () => {
    const r = one([claim('a', [A], { on: '2026-12-16' })], statement([['2026-12-14', 3_000, A, 'SNEHA']]))
    expect(r.a).toMatchObject({ verdict: 'short', outside: null, paid: 3_000 })
  })

  test('someone who added the right number later is not asked again before the statement is new enough', () => {
    const s = statement([['2026-12-12', 50_000, A, 'ROHAN SINGH']])
    const rohan = claim('rohan', [A], { name: 'Rohan Singh', settled: true })
    const aman = (refs: string[]) => claim('aman', refs, { name: 'Aman Verma', on: '2026-12-17' })
    expect(one([rohan, aman([A])], s).aman!.verdict).toBe('reused')
    const both = aman([A, upiRef('2026-12-17', random(1))])
    const r = one([rohan, both], s).aman!
    expect(r).toMatchObject({ verdict: 'outside', outside: 'after' })
    expect(explain(both, r, s, () => 'Rohan Singh')).toBe('One of the numbers was also given for Rohan Singh. Your statement ends on 14 Dec. The other payment looks newer.')
    expect(one([rohan, aman([A, upiRef('2026-12-11', random(2))])], s).aman!.verdict).toBe('reused')
  })

  test('without the day of the answer, the number itself tells the day', () => {
    const r = one([claim('late', [upiRef('2026-12-18', random(1))], { on: null }), claim('fake', [upiRef('2026-12-10', random(2))], { on: null })], statement([['2026-12-12', 50_000, B]]))
    expect(r.late).toMatchObject({ verdict: 'outside', outside: 'after' })
    expect(r.fake!.verdict).toBe('missing')
  })

  test('a payment to the UPI ID used before needs the statement of that account', () => {
    const earlier = [{ account: 'old@okbank', until: '2026-12-08' }]
    const s = statement([['2026-12-12', 50_000, B]])
    const r = one([claim('before', [upiRef('2026-12-06', random(1))], { on: '2026-12-06', earlier }), claim('after', [upiRef('2026-12-10', random(2))], { on: '2026-12-10', earlier })], s)
    expect(r.before).toMatchObject({ verdict: 'outside', outside: 'account', account: 'old@okbank' })
    expect(r.after!.verdict).toBe('missing')
  })

  test('a number on a line that could not be read is not called missing', () => {
    expect(one([claim('a', [A])], { ...statement([['2026-12-12', 50_000, B]]), unread: 1, unreadRefs: [A] }).a).toMatchObject({ verdict: 'unread', rows: [] })
  })

  test('a payment of unknown direction is offered, not confirmed', () => {
    const s = statement([['2026-12-12', 50_000, A, 'SOUND RENTAL'], ['2026-12-12', 50_000, B, 'PRIYA']])
    s.rows[0]!.side = 'unknown'
    const r = one([claim('a', [A]), claim('b', [B])], s)
    expect(r.a).toMatchObject({ verdict: 'likely', suggestion: { row: 0, why: 'side' } })
    expect(r.b!.verdict).toBe('paid')
  })

  test('a similar number is not offered when that payment is too small', () => {
    const s = statement([['2026-12-12', 5_000, A], ['2026-12-12', 50_000, B]])
    expect(one([claim('a', ['634612345687'])], s).a).toMatchObject({ verdict: 'missing', suggestion: null })
  })

  test('only the people who gave the same number are named, not their friends', () => {
    const s = statement([['2026-12-12', 50_000, A, 'RAHUL KUMAR'], ['2026-12-12', 50_000, B, 'PRIYA SHARMA']])
    const r = one([claim('rahul', [A], { name: 'Rahul Kumar' }), claim('priya', [B], { name: 'Priya Sharma' }), claim('greedy', [A, B], { name: 'Aman Verma' })], s)
    expect([r.rahul!.sharedWith, r.priya!.sharedWith]).toEqual([['greedy'], ['greedy']])
    expect([r.rahul!.rows, r.priya!.rows, r.greedy!.rows]).toEqual([[0], [1], [0, 1]])
    expect([r.rahul!.owner, r.priya!.owner]).toEqual(['rahul', 'priya'])
  })

  test('one person of another event with two payments is subtracted once', () => {
    const s = statement([['2026-12-12', 50_000, A], ['2026-12-12', 50_000, B]])
    const used = (id?: number) => [A, B].map((ref) => ({ ref, paise: 50_000, where: 'Tech fest', ...(id ? { id } : {}) }))
    expect(one([claim('a', [A, B])], s, used(7)).a!.verdict).toBe('paid')
    expect(one([claim('a', [A, B])], s, used()).a!.verdict).toBe('reused')
  })

  test('every one of these answers has its own sentence', () => {
    const s: Statement = { ...part([{ from: '2026-12-01', to: '2026-12-05' }, { from: '2026-12-09', to: '2026-12-13' }]), unread: 1, unreadRefs: [A] }
    const people = [
      claim('gap', [upiRef('2026-12-07', random(1))], { on: '2026-12-08' }), claim('late', [upiRef('2026-12-18', random(1))], { on: '2026-12-18' }),
      claim('last', [upiRef('2026-12-14', random(1))], { on: '2026-12-14' }), claim('unread', [A]),
      claim('account', [upiRef('2026-12-06', random(1))], { on: '2026-12-06', earlier: [{ account: 'old@okbank', until: '2026-12-08' }] }),
    ]
    const said = match(people, s, [], TODAY).results.map((result, i) => explain(people[i]!, result, s, String))
    expect(said).toEqual([
      'Your statements do not fully cover 7 Dec, the day of this payment.',
      'Your statement ends on 14 Dec. This payment looks newer.',
      'This payment looks like it is from 14 Dec, the last day in your file, which may not be complete.',
      'The number 6346 1234 5678 is in your file, but the line could not be read. Look it up yourself.',
      'This payment looks like it went to old@okbank, the UPI ID you used before. Add the statement of that account.',
    ])
  })
})

describe('names', () => {
  test.each([
    ['Rahul Kumar', 'RAHUL KUMAR', 1], ['Rahul Kumar', 'MR RAHUL KUMAR', 1], ['Rahul Kumar', 'KUMAR RAHUL', 1], ['Sneha Patil', 'SNEHA PA', 1],
    ['Sri Hari L', 'L SRI HARI', 1], ['Rahul Kumar Singh', 'RAHUL SINGH', 1], ['Rahul', 'RAHUL KUMAR', 0.5], ['Rahul Kumar', 'RAHUL VERMA', 0],
    ['Priya', 'RAHUL KUMAR', 0], ['', 'RAHUL', 0], ['Rahul Kumar', 'rahul.kumar@oksbi', 0], ['R Kumar', 'RAHUL KUMAR', 1], ['Anu', 'ANUSHA RAO', 0.5],
  ] as const)('%s and %s: %s', (a, b, score) => expect(sameName(a, b)).toBe(score))
})

describe('payment numbers', () => {
  test('what people paste', () => {
    expect(readRefs('6346 1234 5678').refs).toEqual([A])
    expect(readRefs('UTR: 634612345678').refs).toEqual([A])
    expect(readRefs('UPI Ref No. 6346 1234 5678').refs).toEqual([A])
    expect(readRefs('₹500 paid 634612345678').refs).toEqual([A])
    expect(readRefs(`${A}, ${B}`).refs).toEqual([A, B])
    expect(readRefs('T2612121022119876543210')).toMatchObject({ refs: [], problem: 'phonepe' })
    expect(readRefs('CICAgKDp8ZqXYg')).toMatchObject({ refs: [], problem: 'google' })
    expect(readRefs('6.34612E+11')).toMatchObject({ refs: [], problem: 'excel' })
    expect(readRefs('63461234567')).toMatchObject({ refs: [], loose: ['63461234567'], problem: 'short' })
    expect(readRefs('paid')).toMatchObject({ refs: [], problem: 'other' })
    expect(readRefs('')).toMatchObject({ refs: [], problem: 'empty' })
  })

  test('phone numbers and account numbers inside a line are not payment numbers', () => {
    expect(extractRefs('UPI/9876543210@ybl/50100012345678/634612345678')).toEqual([A])
    expect(extractRefs('NEFT-AXNGG34612345678-RAHUL')).toEqual([])
    expect(extractRefs('0000634612345678')).toEqual([A])
  })

  test('a number made only of zeros is nobody’s payment', () => {
    expect(readRefs('0000 0000 0000')).toMatchObject({ refs: [], problem: 'other' })
    expect(extractRefs('CASH DEPOSIT 0000000000000000')).toEqual([])
  })

  test('the day inside a payment number', () => {
    expect(refDate('634612345678', '2026-12-20')).toBe('2026-12-12')
    expect(refDate('700112345678', '2027-01-02')).toBe('2027-01-01')
    expect(refDate('636512345678', '2027-01-02')).toBe('2026-12-31')
    expect(refDate('699912345678', '2026-12-20')).toBeNull()
  })

  test('distance counts a swap of neighbours as one mistake', () => {
    expect(refDistance('634612345678', '634612345687')).toBe(1)
    expect(refDistance('634612345678', '63461234567')).toBe(1)
    expect(refDistance('634612345678', '634699990000', 2)).toBe(3)
  })

  test('the quick search for typos finds exactly what the full comparison finds', () => {
    const r = random(77)
    let near = 0
    for (let i = 0; i < 20_000; i++) {
      const digits = Array.from({ length: 12 }, () => String(r.int(0, r.chance(0.5) ? 9 : 2)))
      const other = r.chance(0.3) ? Array.from({ length: 12 }, () => String(r.int(0, 2))) : [...digits]
      for (let edits = r.int(0, 4); edits > 0; edits--) {
        const at = r.int(0, other.length - 2)
        const kind = r.int(0, 3)
        if (kind === 0) other[at] = String(r.int(0, 9))
        else if (kind === 1) other.splice(at, 1)
        else if (kind === 2) other.splice(at, 0, String(r.int(0, 9)))
        else [other[at], other[at + 1]] = [other[at + 1]!, other[at]!]
      }
      const [a, b] = [digits.join(''), other.join('')]
      const expected = refDistance(a, b) <= 2
      if (expected) near++
      expect([a, b, nearestTo([a], 2)(counted([b]))]).toEqual([a, b, expected])
    }
    expect(near).toBeGreaterThan(5000)
  })
})

describe('rules that must hold for any list', () => {
  test('600 random events', () => {
    for (let seed = 1; seed <= 600; seed++) {
      const r = random(seed)
      const list = payments(r.int(5, 60), seed)
      const s: Statement = {
        rows: list.map((p, id) => ({ id, date: p.date, side: p.side, paise: p.paise, refs: [p.ref], payer: p.name, text: `UPI/${p.ref}/${p.name}`, balance: p.balance })),
        from: '2026-12-01', to: '2026-12-28', coveredTo: '2026-12-30', sidesKnown: true, balance: { checked: 0, ok: 0 }, unread: 0,
      }
      const credits = list.filter((p) => p.side === 'credit')
      const claims: Claim[] = []
      const honest = new Set<string>()
      const claimed = new Map<string, number>()
      const add = (c: Omit<Claim, 'id'>) => {
        const id = `c${claims.length}`
        claims.push({ id, ...c })
        for (const ref of c.refs) claimed.set(ref, (claimed.get(ref) ?? 0) + 1)
        return id
      }
      for (const p of credits) {
        const kind = r.int(1, 10)
        if (kind <= 5) honest.add(add({ name: p.name, due: p.paise, refs: [p.ref], on: addDays(p.date, r.int(0, 2)), settled: r.chance(0.2) }))
        if (kind === 6) add({ name: 'COPY CAT', due: p.paise, refs: [r.pick(credits).ref], on: p.date })
        if (kind === 7) add({ name: p.name, due: p.paise + 10_000, refs: [p.ref], on: p.date })
        if (kind === 8) add({ name: p.name, due: p.paise, refs: [upiRef(p.date, r)], on: p.date })
        if (kind === 9) add({ name: p.name, due: p.paise, refs: [], problem: 'phonepe', on: p.date })
      }
      const { results, unclaimed } = match(claims, s, [], '2026-12-31')
      const byId = new Map(results.map((x) => [x.id, x]))
      expect(results.map((x) => x.id)).toEqual(claims.filter((c) => !c.settled).map((c) => c.id))

      const spent = new Map<string, number>()
      const money = new Map<string, number>()
      for (const c of claims) {
        const x = byId.get(c.id)
        if (!c.settled && x?.verdict !== 'paid') continue
        const rows = c.settled ? s.rows.filter((row) => row.refs.some((ref) => c.refs.includes(ref))) : x!.rows.map((id) => s.rows[id]!)
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.every((row) => row.side === 'credit')).toBe(true)
        const key = rows.map((row) => row.id).join()
        spent.set(key, (spent.get(key) ?? 0) + c.due)
        money.set(key, rows.reduce((sum, row) => sum + row.paise, 0))
      }
      for (const [key, sum] of spent) expect(sum).toBeLessThanOrEqual(money.get(key)!)

      for (const c of claims) {
        if (c.settled || !honest.has(c.id) || claimed.get(c.refs[0]!) !== 1) continue
        expect(byId.get(c.id)!.verdict).toBe('paid')
      }
      for (const id of unclaimed) expect(claimed.has(s.rows[id]!.refs[0]!)).toBe(false)

      const order = claims.map((c) => ({ c, at: r.next() })).sort((x, y) => x.at - y.at).map((x) => x.c)
      const again = new Map(match(order, s, [], '2026-12-31').results.map((x) => [x.id, x]))
      for (const [id, x] of byId) expect([id, again.get(id)!.verdict, again.get(id)!.paid]).toEqual([id, x.verdict, x.paid])
    }
  })

  test('3,000 registrations against 6,000 rows stay fast', () => {
    const r = random(9)
    const list = payments(6000, 9)
    const s: Statement = {
      rows: list.map((p, id) => ({ id, date: p.date, side: p.side, paise: p.paise, refs: [p.ref], payer: p.name, text: `UPI/${p.ref}/${p.name}/${p.note}`, balance: null })),
      from: '2026-12-01', to: '2026-12-28', coveredTo: '2026-12-30', sidesKnown: true, balance: { checked: 0, ok: 0 }, unread: 0,
    }
    const claims: Claim[] = Array.from({ length: 3000 }, (_, i) => ({
      id: String(i), name: list[i]!.name, due: list[i]!.paise, refs: [r.chance(0.3) ? upiRef(list[i]!.date, r) : list[i]!.ref], codes: [`PP${String(i).padStart(6, 'A')}`], on: list[i]!.date,
    }))
    const start = performance.now()
    match(claims, s, [], '2026-12-31')
    expect(performance.now() - start).toBeLessThan(6000)
  })
})
