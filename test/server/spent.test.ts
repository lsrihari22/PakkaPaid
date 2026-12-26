import { describe, expect, test } from 'vitest'
import { alreadySpent, type Use, type Wanted } from '../../server/spent.ts'

const A = '634600000001'
const B = '634600000002'
const C = '634600000003'
const wants = (id: number, due: number, ...payments: [string[], number][]): Wanted => ({ id, due, payments: payments.map(([refs, paise]) => ({ refs, paise })) })
const used = (id: number, ref: string, paise: number, where = 'Diwali dinner'): Use => ({ id, ref, paise, where })
const refused = (wanted: Wanted[], uses: Use[]) => Object.fromEntries(alreadySpent(wanted, uses))

describe('is the money already used up?', () => {
  test('a payment nobody used is fine, a used one is not', () => {
    expect(refused([wants(1, 500, [[A], 500])], [])).toEqual({})
    expect(refused([wants(1, 500, [[A], 500])], [used(9, A, 500)])).toEqual({ 1: ['Diwali dinner'] })
    expect(refused([wants(1, 500, [[A], 500])], [used(9, B, 500)])).toEqual({})
  })

  test('one payment for a group covers as many people as it paid for', () => {
    const group: [string[], number] = [[A], 1500]
    expect(refused([wants(1, 500, group), wants(2, 500, group)], [used(9, A, 500)])).toEqual({})
    expect(refused([wants(1, 500, group), wants(2, 500, group), wants(3, 500, group)], [used(9, A, 500, 'Meera')])).toEqual({ 3: ['Meera'] })
    expect(refused([1, 2, 3, 4].map((id) => wants(id, 500, group)), [])).toEqual({ 4: [] })
  })

  test('a person who paid in two parts uses up both', () => {
    const parts: [string[], number][] = [[[A], 300], [[B], 200]]
    expect(refused([wants(1, 500, ...parts)], [])).toEqual({})
    expect(refused([wants(1, 500, ...parts)], [used(9, B, 200)])).toEqual({ 1: ['Diwali dinner'] })
    expect(refused([wants(1, 200, [[B], 200])], [used(9, A, 500), used(9, B, 500)])).toEqual({ 1: ['Diwali dinner'] })
  })

  test('a payment is found again by any of the numbers the bank printed for it', () => {
    expect(refused([wants(1, 500, [[A, C], 500])], [used(9, C, 500)])).toEqual({ 1: ['Diwali dinner'] })
  })

  test('two payments that share a number the bank repeats are still two payments', () => {
    const both = [wants(1, 500, [[A, C], 500]), wants(2, 500, [[B, C], 500])]
    expect(refused(both, [])).toEqual({})
    expect(refused(both, [used(9, A, 500)])).toEqual({ 1: ['Diwali dinner'] })
  })

  test('someone confirmed without a payment is not held up', () => {
    expect(refused([wants(1, 500)], [used(9, A, 500)])).toEqual({})
  })
})
