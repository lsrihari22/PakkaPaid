import { addDays, daysBetween, isoDate } from './dates.ts'

const UPI_ID = /(?:\d+-\d{1,3}|[a-z0-9._]+)@[a-z][a-z0-9]*/gi
const LABELS = new Set(['upi', 'utr', 'rrn', 'ref', 'no', 'id', 'cr', 'dr', 'imps', 'refno', 'txn', 'txnid', 'upiref', 'a', 'm'])

export function extractRefs(text: string): string[] {
  const clean = text.replace(UPI_ID, ' ')
  const found = new Set<string>()
  for (const m of clean.matchAll(/\d+/g)) {
    const run = m[0]
    if (run.length < 12) continue
    const padding = run.slice(0, run.length - 12)
    if (/[^0]/.test(padding) || /^0+$/.test(run)) continue
    const before = /[a-z]+$/i.exec(clean.slice(Math.max(0, m.index - 12), m.index))?.[0]
    if (before && !LABELS.has(before.toLowerCase())) continue
    if (/^[a-z]/i.test(clean.slice(m.index + run.length))) continue
    found.add(run.slice(-12))
  }
  return [...found]
}

export type RefProblem = 'empty' | 'phonepe' | 'google' | 'excel' | 'short' | 'long' | 'other'
export type CleanRef = { ref: string; problem: null } | { ref: null; problem: RefProblem }

export function cleanRef(input: string): CleanRef {
  const text = input.trim()
  if (!text) return { ref: null, problem: 'empty' }
  const tight = text.replace(/[\s\-–.]/g, '')
  if (/^\d{12}$/.test(tight) && !/^0+$/.test(tight)) return { ref: tight, problem: null }
  const inside = extractRefs(text)
  if (inside.length === 1) return { ref: inside[0]!, problem: null }
  const closed = extractRefs(text.replace(/(?<=\d)[\s\-–]+(?=\d)/g, ''))
  if (!inside.length && closed.length === 1) return { ref: closed[0]!, problem: null }
  if (/^\d(\.\d+)?e\+\d+$/i.test(text)) return { ref: null, problem: 'excel' }
  if (/^T\d{18,}$/i.test(tight)) return { ref: null, problem: 'phonepe' }
  if (/^(CIC|AGI|BCR|CAIS)[\w-]{6,}$/.test(tight)) return { ref: null, problem: 'google' }
  if (/^\d+$/.test(tight) && !/^0+$/.test(tight)) return { ref: null, problem: tight.length < 12 ? 'short' : 'long' }
  return { ref: null, problem: 'other' }
}

export interface TypedRefs {
  refs: string[]
  loose: string[]
  appId: string | null
  problem: RefProblem | null
}

export function readRefs(input: string): TypedRefs {
  const one = cleanRef(input)
  if (one.ref) return { refs: [one.ref], loose: [], appId: null, problem: null }
  const refs = extractRefs(input)
  if (refs.length) return { refs, loose: [], appId: null, problem: null }
  if (one.problem === 'phonepe' || one.problem === 'google') return { refs: [], loose: [], appId: input.replace(/\s/g, ''), problem: one.problem }
  const loose = (input.match(/\d[\d\s-]{8,18}\d/g) ?? []).map((run) => run.replace(/\D/g, '')).filter((run) => run.length >= 10 && run.length <= 14)
  return { refs: [], loose, appId: null, problem: one.problem }
}

export function refDate(ref: string, near: string): string | null {
  const day = Number(ref.slice(1, 4))
  if (!/^\d{12}$/.test(ref) || day < 1 || day > 366) return null
  const nearYear = Number(near.slice(0, 4))
  const lastDigit = Number(ref[0])
  let year = nearYear - ((nearYear - lastDigit) % 10)
  if (year < nearYear - 5) year += 10
  const date = addDays(isoDate(year, 1, 1), day - 1)
  return date.slice(0, 4) === String(year) ? date : null
}

export function daysApart(ref: string, date: string | null) {
  const made = date && refDate(ref, date)
  return made ? Math.abs(daysBetween(made, date)) : Infinity
}

function digitCounts(ref: string) {
  const counts = new Uint8Array(10)
  for (let i = 0; i < ref.length; i++) counts[ref.charCodeAt(i) - 48]!++
  return counts
}

export function nearestTo(typed: string[], limit: number) {
  const wanted = typed.map((ref) => ({ ref, counts: digitCounts(ref) }))
  return (refs: { ref: string; counts: Uint8Array }[]) =>
    refs.some((other) =>
      wanted.some(({ ref, counts }) => {
        let gap = 0
        for (let digit = 0; digit < 10; digit++) gap += Math.abs(counts[digit]! - other.counts[digit]!)
        return gap <= limit * 2 && refDistance(ref, other.ref, limit) <= limit
      }),
    )
}

export const counted = (refs: string[]) => refs.map((ref) => ({ ref, counts: digitCounts(ref) }))

export function refDistance(a: string, b: string, limit = 99): number {
  const width = b.length + 1
  let beforeLast = new Uint8Array(width)
  let last = Uint8Array.from({ length: width }, (_, j) => j)
  let now = new Uint8Array(width)
  for (let i = 1; i <= a.length; i++) {
    now[0] = i
    let lowest = i
    for (let j = 1; j < width; j++) {
      const same = a.charCodeAt(i - 1) === b.charCodeAt(j - 1)
      let best = Math.min(last[j]! + 1, now[j - 1]! + 1, last[j - 1]! + (same ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, beforeLast[j - 2]! + 1)
      now[j] = best
      if (best < lowest) lowest = best
    }
    if (lowest > limit) return limit + 1
    ;[beforeLast, last, now] = [last, now, beforeLast]
  }
  return last[b.length]!
}

export const groupDigits = (ref: string) => ref.replace(/(\d{4})(?=\d)/g, '$1 ')
