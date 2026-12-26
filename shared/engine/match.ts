import { addDays, daysBetween } from './dates.ts'
import { counted, nearestTo, refDate, type RefProblem } from './refs.ts'
import type { Row, Statement } from './statement.ts'

export interface Claim {
  id: string
  name: string
  due: number
  refs: string[]
  loose?: string[]
  problem?: RefProblem | null
  codes?: string[]
  on?: string | null
  settled?: boolean
}

export interface UsedElsewhere {
  ref: string
  paise: number
  where: string
}

export type Verdict = 'paid' | 'short' | 'reused' | 'likely' | 'outside' | 'missing' | 'noref'

export interface Result {
  id: string
  verdict: Verdict
  due: number
  paid: number
  rows: number[]
  extra: number
  sharedWith: string[]
  usedIn: string[]
  owner: string | null
  suggestion: { row: number; why: 'typo' | 'name' } | null
  outside: 'before' | 'after' | null
  reason: 'sent' | 'returned' | null
}

export interface Outcome {
  results: Result[]
  unclaimed: number[]
}

export function rowKey(row: Row) {
  let hash = 0x811c9dc5
  for (const c of row.text.toUpperCase().replace(/[^A-Z0-9]/g, '')) hash = Math.imul(hash ^ c.charCodeAt(0), 0x01000193) >>> 0
  return `~${row.date ?? ''}~${row.paise}~${hash.toString(16)}`
}

export const evidenceOf = (row: Row) => (row.refs.length ? row.refs : [rowKey(row)])

const TITLES = new Set(['MR', 'MRS', 'MS', 'DR', 'SHRI', 'SMT', 'SRI', 'KUM', 'MASTER', 'MISS'])

function nameParts(name: string) {
  const parts = name.toUpperCase().replace(/[^A-Z\s.]/g, ' ').split(/[\s.]+/).filter(Boolean)
  return parts.length > 1 && TITLES.has(parts[0]!) ? parts.slice(1) : parts
}

export function sameName(given: string, payer: string): 0 | 0.5 | 1 {
  if (payer.includes('@')) return 0
  const a = nameParts(given)
  const b = nameParts(payer)
  if (!a.length || !b.length) return 0
  const cut = b.at(-1)!
  const [few, many, fewIsPayer] = a.length <= b.length ? [a, b, false] : [b, a, true]
  const free = [...many]
  let strong = 0
  for (const part of few) {
    const at = free.findIndex((other) => {
      if (part === other) return true
      const [short, long] = part.length <= other.length ? [part, other] : [other, part]
      if (!long.startsWith(short)) return false
      const shortened = (fewIsPayer ? part : other) === cut && short === cut
      return short.length === 1 || short.length >= 3 || shortened
    })
    if (at < 0) return a.join('') === b.join('') ? 1 : 0
    if (Math.min(part.length, free[at]!.length) >= 3) strong++
    free.splice(at, 1)
  }
  if (!strong) return a.join('') === b.join('') ? 1 : 0
  return strong >= 2 || (few.length >= 2 && strong >= 1) ? 1 : 0.5
}

class Groups {
  private parent = new Map<string, string>()
  find(key: string): string {
    const parent = this.parent.get(key)
    if (parent === undefined || parent === key) {
      this.parent.set(key, key)
      return key
    }
    const root = this.find(parent)
    this.parent.set(key, root)
    return root
  }
  join(a: string, b: string) {
    this.parent.set(this.find(a), this.find(b))
  }
}

const isCredit = (row: Row) => row.side !== 'debit'
const tight = (text: string) => text.toUpperCase().replace(/\s+/g, '')

export function match(claims: Claim[], statement: Statement, used: UsedElsewhere[] = [], today: string): Outcome {
  const { rows } = statement
  const byRef = new Map<string, Row[]>()
  for (const row of rows) {
    for (const ref of new Set([...row.refs, rowKey(row)])) byRef.set(ref, [...(byRef.get(ref) ?? []), row])
  }
  const codes = new Map<string, Claim[]>()
  for (const claim of claims) {
    for (const code of claim.codes ?? []) if (code.length >= 8) codes.set(code.toUpperCase(), [...(codes.get(code.toUpperCase()) ?? []), claim])
  }
  const codeRows = new Map<string, Row[]>()
  if (codes.size) {
    const lengths = new Set([...codes.keys()].map((code) => code.length))
    for (const row of rows) {
      const text = tight(row.text)
      for (const length of lengths) {
        for (let i = 0; i + length <= text.length; i++) {
          for (const claim of codes.get(text.slice(i, i + length)) ?? []) codeRows.set(claim.id, [...(codeRows.get(claim.id) ?? []), row])
        }
      }
    }
  }

  const linked = new Map<string, Row[]>()
  const groups = new Groups()
  for (const claim of claims) {
    const found = new Set([...claim.refs.flatMap((ref) => byRef.get(ref) ?? []), ...(codeRows.get(claim.id) ?? [])])
    linked.set(claim.id, [...found])
    groups.find(`c${claim.id}`)
    for (const row of found) groups.join(`c${claim.id}`, `r${row.id}`)
  }
  const rowsByGroup = new Map<string, Set<Row>>()
  const claimsByGroup = new Map<string, Claim[]>()
  for (const claim of claims) {
    const group = groups.find(`c${claim.id}`)
    claimsByGroup.set(group, [...(claimsByGroup.get(group) ?? []), claim])
    const set = rowsByGroup.get(group) ?? new Set<Row>()
    for (const row of linked.get(claim.id)!) set.add(row)
    rowsByGroup.set(group, set)
  }

  const taken = new Set<number>()
  for (const set of rowsByGroup.values()) for (const row of set) taken.add(row.id)
  for (const use of used) for (const row of byRef.get(use.ref) ?? []) taken.add(row.id)
  const free = rows.filter((row) => isCredit(row) && !taken.has(row.id))

  const results = new Map<string, Result>()
  const blank = (claim: Claim): Result => ({
    id: claim.id, verdict: 'missing', due: claim.due, paid: 0, rows: [], extra: 0, sharedWith: [], usedIn: [], owner: null,
    suggestion: null, outside: null, reason: null,
  })
  const lost: Claim[] = []

  for (const [group, members] of claimsByGroup) {
    const open = members.filter((claim) => !claim.settled)
    if (!open.length) continue
    const all = [...rowsByGroup.get(group)!].sort((a, b) => a.id - b.id)
    const credits = all.filter(isCredit)
    if (!credits.length) {
      for (const claim of open) {
        if (all.length) results.set(claim.id, { ...blank(claim), reason: 'sent', rows: all.map((row) => row.id) })
        else lost.push(claim)
      }
      continue
    }
    const received = credits.reduce((sum, row) => sum + row.paise, 0)
    const returned = all.filter((row) => row.side === 'debit').reduce((sum, row) => sum + row.paise, 0)
    const net = Math.max(0, received - returned)
    const elsewhere = used.filter((use) => credits.some((row) => row.refs.includes(use.ref) || rowKey(row) === use.ref))
    const spent =
      members.filter((claim) => claim.settled).reduce((sum, claim) => sum + claim.due, 0) + elsewhere.reduce((sum, use) => sum + use.paise, 0)
    const left = Math.max(0, net - spent)
    const due = open.reduce((sum, claim) => sum + claim.due, 0)
    const base = (claim: Claim): Result => ({
      ...blank(claim),
      rows: credits.map((row) => row.id),
      paid: net,
      sharedWith: members.filter((other) => other.id !== claim.id).map((other) => other.id),
      usedIn: [...new Set(elsewhere.map((use) => use.where))],
    })
    if (net === 0) for (const claim of open) results.set(claim.id, { ...base(claim), reason: 'returned' })
    else if (left >= due) for (const claim of open) results.set(claim.id, { ...base(claim), verdict: 'paid', extra: left - due })
    else if (members.length === 1 && !spent) results.set(open[0]!.id, { ...base(open[0]!), verdict: 'short' })
    else {
      const named = members.filter((claim) => credits.some((row) => sameName(claim.name, row.payer) === 1))
      const owner = named.length === 1 ? named[0]!.id : null
      for (const claim of open) results.set(claim.id, { ...base(claim), verdict: 'reused', owner })
    }
  }

  const wishes = new Map<number, string[]>()
  const wish = (claim: Claim, row: Row, why: 'typo' | 'name') => {
    results.set(claim.id, { ...blank(claim), verdict: 'likely', paid: row.paise, rows: [row.id], suggestion: { row: row.id, why } })
    wishes.set(row.id, [...(wishes.get(row.id) ?? []), claim.id])
  }
  const undecided: Claim[] = []
  const freeRefs = lost.length ? free.map((row) => ({ row, refs: counted(row.refs) })) : []
  for (const claim of lost) {
    const typed = [...claim.refs.filter((ref) => ref.length === 12), ...(claim.loose ?? [])]
    const isNear = nearestTo(typed, 2)
    const near = freeRefs.filter(({ refs }) => isNear(refs))
    if (near.length === 1) wish(claim, near[0]!.row, 'typo')
    else undecided.push(claim)
  }
  const byName: Claim[] = []
  for (const claim of undecided) {
    const outside = claim.refs.length ? outsideOf(claim, statement, today) : null
    if (outside) results.set(claim.id, { ...blank(claim), verdict: 'outside', outside })
    else byName.push(claim)
  }
  for (const claim of byName) {
    const scored = free
      .filter((row) => row.paise === claim.due && !wishes.has(row.id) && fits(claim, row))
      .map((row) => ({ row, score: sameName(claim.name, row.payer) }))
      .filter((one) => one.score > 0)
    const top = Math.max(0, ...scored.map((one) => one.score))
    const best = scored.filter((one) => one.score === top)
    const rivals = (row: Row) => byName.some((other) => other !== claim && other.due === claim.due && sameName(other.name, row.payer) >= top)
    if (best.length === 1 && !rivals(best[0]!.row)) wish(claim, best[0]!.row, 'name')
    else results.set(claim.id, { ...blank(claim), verdict: claim.refs.length ? 'missing' : 'noref' })
  }
  for (const [row, ids] of wishes) {
    if (ids.length < 2) continue
    for (const id of ids) {
      const claim = claims.find((one) => one.id === id)!
      results.set(id, { ...blank(claim), verdict: claim.refs.length ? 'missing' : 'noref' })
    }
    wishes.delete(row)
  }

  return {
    results: claims.filter((claim) => !claim.settled).map((claim) => results.get(claim.id)!),
    unclaimed: free.filter((row) => !wishes.has(row.id)).map((row) => row.id),
  }
}

function fits(claim: Claim, row: Row) {
  if (!claim.on || !row.date) return true
  const days = daysBetween(row.date, claim.on)
  return days >= -2 && days <= 60
}

function outsideOf(claim: Claim, statement: Statement, today: string): 'before' | 'after' | null {
  const { from, coveredTo } = statement
  if (!from || !coveredTo) return null
  const anchor = claim.on ?? today
  const hinted = claim.refs.map((ref) => refDate(ref, anchor)).find((day) => day && daysBetween(day, anchor) >= -1 && daysBetween(day, anchor) <= 60)
  const day = hinted ?? claim.on
  if (!day) return null
  if (day >= coveredTo) return 'after'
  if (claim.on && claim.on >= addDays(coveredTo, 1) && !hinted) return 'after'
  return day < from ? 'before' : null
}
