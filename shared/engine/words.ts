import { shortDate } from '../dates.ts'
import type { Claim, Result, Verdict } from './match.ts'
import { rupees } from './money.ts'
import { groupDigits } from './refs.ts'
import type { Row, Statement } from './statement.ts'

export type Tone = 'good' | 'warn' | 'bad' | 'wait'

export const VERDICTS: Verdict[] = ['paid', 'likely', 'reused', 'short', 'missing', 'noref', 'outside']

export const LABELS: Record<Verdict, { label: string; tone: Tone }> = {
  paid: { label: 'Paid', tone: 'good' },
  likely: { label: 'Probably paid', tone: 'warn' },
  reused: { label: 'Number used twice', tone: 'bad' },
  short: { label: 'Paid less', tone: 'bad' },
  missing: { label: 'Not in the statement', tone: 'bad' },
  noref: { label: 'No usable number', tone: 'warn' },
  outside: { label: 'Newer statement needed', tone: 'wait' },
}

const list = (names: string[]) => {
  const shown = names.slice(0, 3)
  const more = names.length - shown.length
  if (more > 0) return `${shown.join(', ')} and ${more} more`
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '')
}

function arrival(rows: Row[]) {
  const credits = rows.filter((row) => row.side !== 'debit')
  const total = credits.reduce((sum, row) => sum + row.paise, 0)
  const last = credits.at(-1)
  const payers = [...new Set(credits.map((row) => row.payer).filter(Boolean))]
  return `${rupees(total)} arrived${last?.date ? ` on ${shortDate(last.date)}` : ''}${payers.length ? ` from ${list(payers)}` : ''}`
}

const number = (claim: { refs: string[]; typed?: string }) => (claim.refs[0] ? groupDigits(claim.refs[0]) : (claim.typed ?? ''))

function noNumber(claim: Claim & { typed?: string }) {
  const digits = (claim.typed ?? '').replace(/\D/g, '').length
  switch (claim.problem) {
    case 'phonepe':
      return 'They gave PhonePe’s own ID. Banks do not show it. Ask for the 12-digit UTR.'
    case 'google':
      return 'They gave Google’s own ID. Banks do not show it. Ask for the 12-digit UPI transaction ID.'
    case 'excel':
      return 'Excel shortened this number, so the last digits are lost. Download the answers again as CSV from Google Sheets.'
    case 'short':
    case 'long':
      return `The number has ${digits} digits. It should have 12.`
    case 'other':
      return `“${(claim.typed ?? '').slice(0, 40)}” is not a payment number.`
    default:
      return 'No payment number given.'
  }
}

export function explain(claim: Claim & { typed?: string }, result: Result, statement: Statement, nameOf: (id: string) => string): string {
  const rows = result.rows.map((id) => statement.rows[id]!)
  const others = result.sharedWith.map(nameOf)
  switch (result.verdict) {
    case 'paid':
      return [
        `${arrival(rows)}.`,
        others.length ? `The same payment also covers ${list(others)}.` : '',
        result.extra ? `${rupees(result.extra)} more than needed.` : '',
      ].filter(Boolean).join(' ')
    case 'short':
      return `Only ${arrival(rows)}. The price is ${rupees(result.due)}.`
    case 'reused':
      return [
        `${arrival(rows)}.`,
        others.length ? `${list(others)} gave the same number.` : '',
        result.usedIn.length ? `It was already used for ${list(result.usedIn)}.` : '',
        result.owner === claim.id ? 'The name fits this person.' : result.owner ? `The name fits ${nameOf(result.owner)}.` : '',
      ].filter(Boolean).join(' ')
    case 'likely': {
      const row = rows[0]!
      return result.suggestion!.why === 'typo'
        ? `They typed ${number(claim)}, your statement has ${groupDigits(row.refs[0] ?? '')}. ${arrival(rows)}.`
        : `${claim.refs.length ? 'The number does not match' : 'There is no usable number'}, but ${arrival(rows)}.`
    }
    case 'outside':
      return result.outside === 'after'
        ? `Your statement ends on ${shortDate(statement.coveredTo!)}. This payment looks newer.`
        : `Your statement starts on ${shortDate(statement.from!)}. This payment looks older.`
    case 'missing':
      if (result.reason === 'sent') return 'This number belongs to a payment you sent, not one you received.'
      if (result.reason === 'returned') return 'The money arrived, but it was sent back.'
      return `No payment with the number ${number(claim)} arrived${statement.from && statement.coveredTo ? ` between ${shortDate(statement.from)} and ${shortDate(statement.coveredTo)}` : ''}.`
    case 'noref':
      return noNumber(claim)
  }
}
