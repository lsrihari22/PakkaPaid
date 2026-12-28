import { addDays, daysBetween } from './dates.ts'
import { counted, nearestTo, refDate, type RefProblem } from './refs.ts'
import type { Row, Statement } from './statement.ts'

export interface Claim {
  id: string
  name: string
  payer?: string
  due: number
  refs: string[]
  loose?: string[]
  problem?: RefProblem | null
  codes?: string[]
  on?: string | null
  since?: string | null
  settled?: boolean
  earlier?: { account: string; until: string }[]
}

export interface UsedElsewhere {
  id?: number
  ref: string
  paise: number
  where: string
}

export type Verdict = 'paid' | 'short' | 'reused' | 'likely' | 'unread' | 'outside' | 'missing' | 'noref'

export interface Result {
  id: string
  verdict: Verdict
  due: number
  paid: number
  left: number
  rows: number[]
  extra: number
  sharedWith: string[]
  usedIn: string[]
  owner: string | null
  otherName: boolean
  early: number | null
  suggestion: { row: number; why: 'typo' | 'name' | 'side' } | null
  outside: 'before' | 'after' | 'gap' | 'account' | null
  day: string | null
  account: string | null
  reason: 'sent' | 'returned' | null
}

export const doubtful = (result: Result) => result.otherName || result.early !== null

export interface Outcome {
  results: Result[]
  unclaimed: number[]
  manyNames: boolean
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

const readable = (payer: string) => !payer.includes('@') && nameParts(payer).some((part) => part.length >= 3)

function related(given: string, payer: string) {
  if (sameName(given, payer) > 0) return true
  const parts = nameParts(given).filter((part) => part.length >= 3)
  return nameParts(payer).some((other) => other.length >= 3 && parts.some((part) => part.startsWith(other) || other.startsWith(part)))
}

function fromOther(claims: Claim[], rows: Row[]) {
  const payers = rows.map((row) => row.payer).filter(readable)
  const names = claims.flatMap((claim) => [claim.name, claim.payer ?? ''])
  return payers.length > 0 && !payers.some((payer) => names.some((name) => related(name, payer)))
}

function daysEarly(claim: Claim, rows: Row[]) {
  const first = rows.flatMap((row) => (isCredit(row) && row.date ? [row.date] : [])).sort()[0]
  const days = first && claim.since ? daysBetween(first, claim.since) : 0
  return days > 7 ? days : null
}

export class Groups {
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
const sumOf = (rows: Row[]) => rows.reduce((sum, row) => sum + row.paise, 0)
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
    id: claim.id, verdict: 'missing', due: claim.due, paid: 0, left: 0, rows: [], extra: 0, sharedWith: [], usedIn: [], owner: null,
    otherName: false, early: null, suggestion: null, outside: null, day: null, account: null, reason: null,
  })
  const lost: Claim[] = []
  const elsewhenOf = (claim: Claim) => (claim.refs.some((ref) => !byRef.has(ref)) ? outsideOf(claim, statement, today, byRef) : null)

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
    const returned = sumOf(all.filter((row) => row.side === 'debit'))
    const net = Math.max(0, sumOf(credits) - returned)
    const elsewhere = used.filter((use) => credits.some((row) => row.refs.includes(use.ref) || rowKey(row) === use.ref))
    const uses = new Map(elsewhere.map((use, i) => [use.id ?? `n${i}`, use.paise]))
    const spent = members.filter((claim) => claim.settled).reduce((sum, claim) => sum + claim.due, 0) + [...uses.values()].reduce((sum, paise) => sum + paise, 0)
    const left = Math.max(0, net - spent)
    const due = open.reduce((sum, claim) => sum + claim.due, 0)
    const givers = new Map(credits.map((row) => [row, members.filter((claim) => linked.get(claim.id)!.includes(row))]))
    const unclear = credits.find((row) => row.side === 'unknown')
    const base = (claim: Claim): Result => {
      const mine = credits.filter((row) => givers.get(row)!.includes(claim))
      const sharers = new Set(mine.flatMap((row) => givers.get(row)!))
      return {
        ...blank(claim),
        rows: mine.map((row) => row.id),
        paid: Math.max(0, sumOf(mine) - returned),
        left,
        sharedWith: members.filter((other) => other !== claim && sharers.has(other)).map((other) => other.id),
        usedIn: [...new Set(elsewhere.filter((use) => mine.some((row) => row.refs.includes(use.ref) || rowKey(row) === use.ref)).map((use) => use.where))],
      }
    }
    if (net === 0) for (const claim of open) results.set(claim.id, { ...base(claim), reason: 'returned' })
    else if (left >= due) {
      for (const claim of open) {
        const paid: Result = { ...base(claim), verdict: 'paid', extra: left - due, otherName: fromOther(members, credits), early: daysEarly(claim, linked.get(claim.id)!) }
        results.set(claim.id, unclear ? { ...paid, verdict: 'likely', suggestion: { row: unclear.id, why: 'side' } } : paid)
      }
    } else if (members.length === 1 && !spent) {
      const elsewhen = elsewhenOf(open[0]!)
      results.set(open[0]!.id, { ...base(open[0]!), verdict: elsewhen ? 'outside' : 'short', ...elsewhen })
    } else {
      const ownerOf = (row: Row) => {
        const named = givers.get(row)!.filter((claim) => sameName(claim.name, row.payer) === 1)
        const fitting = named.length ? named : givers.get(row)!.filter((claim) => sameName(claim.payer ?? '', row.payer) === 1)
        return fitting.length === 1 ? fitting[0]!.id : null
      }
      const owners = new Map(credits.map((row) => [row, ownerOf(row)]))
      for (const claim of open) {
        const mine = linked.get(claim.id)!.flatMap((row) => owners.get(row) ?? [])
        const own = credits.filter((row) => owners.get(row) === claim.id)
        const owner = mine.includes(claim.id) ? claim.id : (mine[0] ?? null)
        const elsewhen = owner === claim.id ? null : elsewhenOf(claim)
        const less = !spent && !returned && own.length > 0 && own.length === base(claim).rows.length && sumOf(own) < claim.due
        results.set(claim.id, { ...base(claim), verdict: elsewhen ? 'outside' : less ? 'short' : 'reused', owner, ...elsewhen })
      }
    }
  }

  const wishes = new Map<number, string[]>()
  const wish = (claim: Claim, row: Row, why: 'typo' | 'name') => {
    results.set(claim.id, { ...blank(claim), verdict: 'likely', paid: row.paise, rows: [row.id], suggestion: { row: row.id, why }, otherName: fromOther([claim], [row]) })
    wishes.set(row.id, [...(wishes.get(row.id) ?? []), claim.id])
  }
  const undecided: Claim[] = []
  const freeRefs = lost.length ? free.map((row) => ({ row, refs: counted(row.refs) })) : []
  const unread = new Set(statement.unreadRefs)
  for (const claim of lost) {
    if (claim.refs.some((ref) => unread.has(ref))) {
      const sharedWith = claims.filter((other) => other !== claim && other.refs.some((ref) => unread.has(ref) && claim.refs.includes(ref))).map((other) => other.id)
      results.set(claim.id, { ...blank(claim), verdict: 'unread', sharedWith })
      continue
    }
    const typed = [...claim.refs.filter((ref) => ref.length === 12), ...(claim.loose ?? [])]
    const isNear = nearestTo(typed, 2)
    const near = freeRefs.filter(({ row, refs }) => row.paise >= claim.due && isNear(refs))
    if (near.length === 1) wish(claim, near[0]!.row, 'typo')
    else undecided.push(claim)
  }
  const byName: Claim[] = []
  for (const claim of undecided) {
    const elsewhen = elsewhenOf(claim)
    if (elsewhen) results.set(claim.id, { ...blank(claim), verdict: 'outside', ...elsewhen })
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

  const named = [...results.values()].filter((result) => result.verdict === 'paid' || result.verdict === 'likely')
  const manyNames = named.length >= 5 && named.filter((result) => result.otherName).length > named.length / 2
  if (manyNames) for (const result of named) result.otherName = false

  return {
    results: claims.filter((claim) => !claim.settled).map((claim) => results.get(claim.id)!),
    unclaimed: free.filter((row) => !wishes.has(row.id)).map((row) => row.id),
    manyNames,
  }
}

function fits(claim: Claim, row: Row) {
  if (!claim.on || !row.date) return true
  const days = daysBetween(row.date, claim.on)
  return days >= -2 && days <= 60
}

function outsideOf(claim: Claim, statement: Statement, today: string, known: Map<string, Row[]>): Pick<Result, 'outside' | 'day' | 'account'> | null {
  const { from, coveredTo } = statement
  if (!from || !coveredTo) return null
  const complete = statement.complete ?? [{ from, to: addDays(coveredTo, -1) }]
  const latest = claim.on ?? today
  const oldest = addDays(latest, claim.on ? -60 : -400)
  const made = claim.refs.filter((ref) => !known.has(ref)).flatMap((ref) => refDate(ref, latest) ?? []).filter((day) => day >= oldest && day <= addDays(latest, 1))
  for (const day of made.length || !claim.on ? made : [claim.on]) {
    const account = claim.earlier?.find((one) => day <= one.until)?.account
    if (account) return { outside: 'account', day, account }
    if (complete.some((span) => day >= span.from && day <= span.to)) continue
    return { outside: day >= coveredTo ? 'after' : day <= from ? 'before' : 'gap', day, account: null }
  }
  return null
}
