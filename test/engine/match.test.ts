import { describe, expect, test } from 'vitest'
import { addDays } from '../../shared/engine/dates.ts'
import { evidenceOf, match, sameName, type Claim, type Result } from '../../shared/engine/match.ts'
import { counted, extractRefs, nearestTo, readRefs, refDate, refDistance } from '../../shared/engine/refs.ts'
import type { Row, Statement } from '../../shared/engine/statement.ts'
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
