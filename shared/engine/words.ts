import { shortDate } from '../dates.ts'
import type { Claim, Result, Verdict } from './match.ts'
import { rupees } from './money.ts'
import { groupDigits } from './refs.ts'
import type { Row, Statement } from './statement.ts'

export type Tone = 'good' | 'warn' | 'bad' | 'wait'

export const VERDICTS: Verdict[] = ['paid', 'likely', 'unread', 'reused', 'short', 'missing', 'noref', 'outside']

export const LABELS: Record<Verdict, { label: string; tone: Tone }> = {
  paid: { label: 'Paid', tone: 'good' },
  likely: { label: 'Probably paid', tone: 'warn' },
  reused: { label: 'Number used twice', tone: 'bad' },
  short: { label: 'Paid less', tone: 'bad' },
  missing: { label: 'Not in the statement', tone: 'bad' },
  noref: { label: 'No usable number', tone: 'warn' },
  unread: { label: 'Line not readable', tone: 'warn' },
  outside: { label: 'Another statement needed', tone: 'wait' },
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
        result.otherName ? 'The name does not fit.' : '',
        result.early ? `That was ${result.early} days before they registered.` : '',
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
      if (result.suggestion!.why === 'side') return `${arrival(rows).replace(' arrived', '')}. This file does not say if that payment came in or went out.`
      return result.suggestion!.why === 'typo'
        ? `They typed ${number(claim)}, your statement has ${groupDigits(row.refs[0] ?? '')}. ${arrival(rows)}.${result.otherName ? ' The name does not fit.' : ''}`
        : `${claim.refs.length ? 'The number does not match' : 'There is no usable number'}, but ${arrival(rows)}.`
    }
    case 'unread':
      return `The number ${number(claim)} is in your file, but the line could not be read. Look it up yourself.${others.length ? ` ${list(others)} gave the same number, so check that the money covers everyone.` : ''}`
    case 'outside': {
      const also = [...others, ...result.usedIn]
      const part = also.length ? `One of the numbers was also given for ${list(also)}. ` : rows.length ? `${arrival(rows)}, but the price is ${rupees(result.due)}. ` : ''
      const which = rows.length ? 'The other payment' : 'This payment'
      if (result.outside === 'account') return `${part}${which} looks like it went to ${result.account}, the UPI ID you used before. Add the statement of that account.`
      if (result.outside === 'gap') return `${part}Your statements do not fully cover ${shortDate(result.day!)}, the day of ${rows.length ? 'the other' : 'this'} payment.`
      const [after, edge] = [result.outside === 'after', shortDate(result.outside === 'after' ? statement.coveredTo! : statement.from!)]
      if (result.day === (after ? statement.coveredTo : statement.from)) return `${part}${which} looks like it is from ${edge}, the ${after ? 'last' : 'first'} day in your file, which may not be complete.`
      return after ? `${part}Your statement ends on ${edge}. ${which} looks newer.` : `${part}Your statement starts on ${edge}. ${which} looks older.`
    }
    case 'missing':
      if (result.reason === 'sent') return 'This number belongs to a payment you sent, not one you received.'
      if (result.reason === 'returned') return 'The money arrived, but it was sent back.'
      return `No payment with the number ${number(claim)} arrived${statement.from && statement.coveredTo ? ` between ${shortDate(statement.from)} and ${shortDate(statement.coveredTo)}` : ''}.`
    case 'noref':
      return noNumber(claim)
  }
}
