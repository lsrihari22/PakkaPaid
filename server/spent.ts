import { Groups } from '../shared/engine/match.ts'

export interface Payment {
  refs: string[]
  paise: number
}

export interface Wanted {
  id: number
  due: number
  payments: Payment[]
}

export interface Use {
  id: number
  ref: string
  paise: number
  where: string
}

export function alreadySpent(wanted: Wanted[], uses: Use[]): Map<number, string[]> {
  const groups = new Groups()
  const payments = new Map<string, number>()
  const byRef = new Map<string, Set<string>>()
  const keyOf = ({ refs, paise }: Payment) => `p${paise}=${[...refs].sort().join('+')}`
  const joinAll = (keys: Iterable<string>) => {
    const [first, ...rest] = keys
    for (const key of rest) groups.join(first!, key)
  }
  for (const { id, payments: given } of wanted) {
    for (const payment of given) {
      const key = keyOf(payment)
      payments.set(key, payment.paise)
      groups.join(`w${id}`, key)
      for (const ref of payment.refs) byRef.set(ref, (byRef.get(ref) ?? new Set()).add(key))
    }
  }

  const people = new Map<number, { paise: number; where: string; keys: Set<string> }>()
  for (const { id, ref, paise, where } of uses) {
    const person = people.get(id) ?? { paise, where, keys: new Set() }
    for (const key of byRef.get(ref) ?? []) person.keys.add(key)
    people.set(id, person)
  }
  const takers = [...people.values()].filter(({ keys }) => keys.size)
  for (const { keys } of takers) joinAll(keys)

  const left = new Map<string, number>()
  const add = (key: string, paise: number) => left.set(groups.find(key), (left.get(groups.find(key)) ?? 0) + paise)
  for (const [key, paise] of payments) add(key, paise)
  for (const { keys, paise } of takers) {
    const [first] = keys
    add(first!, -Math.min(paise, [...keys].reduce((sum, key) => sum + payments.get(key)!, 0)))
  }

  const refused = new Map<number, string[]>()
  for (const { id, due, payments: given } of wanted) {
    if (!given.length) continue
    if (left.get(groups.find(`w${id}`))! >= due) {
      add(`w${id}`, -due)
      continue
    }
    const mine = given.map(keyOf)
    refused.set(id, [...new Set(takers.filter(({ keys }) => mine.some((key) => keys.has(key))).map(({ where }) => where))])
  }
  return refused
}
