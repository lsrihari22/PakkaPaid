import { longDateTime } from '../shared/dates.ts'
import { rupees } from '../shared/engine/money.ts'
import type { Problem } from '../shared/types.ts'

export interface Message {
  subject: string
  text: string
  html: string
  qr?: string
}

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

function plain(value: string, max = 100) {
  let text = value.replace(/\s+/g, ' ')
  for (let before = ''; before !== text; ) {
    before = text
    text = text.replace(/[a-z][a-z\d+.-]*:\/+|\/{2,}|www\./gi, '')
  }
  return text.replace(/(?<=[\p{L}\d])\.(?=\p{L})/gu, '. ').replace(/(\d)\.(?=\d+\.\d+\.\d)/g, '$1. ').trim().slice(0, max)
}

const reachable = (contact: string) => (/^[\w.+-]+@[a-z\d-]+(\.[a-z\d-]+)+$/i.test(contact) ? contact : plain(contact))

interface Parts {
  heading: string
  lines: string[]
  button?: { label: string; url: string }
  after?: string[]
  qr?: string
}

function build(subject: string, { heading, lines, button, after = [], qr }: Parts): Message {
  const text = [heading, '', ...lines, ...(button ? ['', `${button.label}: ${button.url}`] : []), ...(after.length ? ['', ...after] : [])].join('\n')
  const p = (line: string) => `<p style="margin:0 0 12px;font-size:16px;line-height:1.5">${escape(line)}</p>`
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:24px 12px;background:#f4f1ea;color:#1b1a17;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden">
<div style="background:#ffb81c;padding:12px 24px;font-weight:700;font-size:15px">PakkaPaid</div>
<div style="padding:24px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.25">${escape(heading)}</h1>
${lines.map(p).join('\n')}
${qr ? '<p style="margin:16px 0;text-align:center"><img src="cid:ticket" alt="Entry QR code" width="240" height="240" style="border:0"></p>' : ''}
${button ? `<p style="margin:20px 0"><a href="${escape(button.url)}" style="display:inline-block;background:#1b1a17;color:#fff;text-decoration:none;font-weight:600;font-size:16px;padding:12px 20px;border-radius:8px">${escape(button.label)}</a></p>` : ''}
${after.map((line) => `<p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#5d594f">${escape(line)}</p>`).join('\n')}
</div></div></body></html>`
  return { subject, text, html, ...(qr ? { qr } : {}) }
}

export const verifyEmail = (url: string) =>
  build('Confirm your email for PakkaPaid', {
    heading: 'Confirm your email',
    lines: ['Tap the button to confirm this address. After that you can publish events.'],
    button: { label: 'Confirm email', url },
    after: ['The link works for 48 hours. If you did not create an account, ignore this email.'],
  })

export const resetEmail = (url: string) =>
  build('Set a new PakkaPaid password', {
    heading: 'Set a new password',
    lines: ['Tap the button to choose a new password.'],
    button: { label: 'Choose a password', url },
    after: ['The link works for 1 hour. If you did not ask for this, ignore this email. Your password has not changed.'],
  })

export interface TicketMail {
  event: { title: string; starts_at: Date; venue: string; contact: string }
  name: string
  ticket: string
  quantity: number
  amountPaise: number
  code: string
  gateCode: string
  url: string
}

export function ticketEmail(mail: TicketMail) {
  const title = plain(mail.event.title)
  return build(`Your ticket for ${title}`, {
    heading: `You're in, ${plain(mail.name, 60)}`,
    lines: [
      `${title}, ${longDateTime(mail.event.starts_at)}${mail.event.venue ? `, ${plain(mail.event.venue, 160)}` : ''}.`,
      `${plain(mail.ticket, 60)}${mail.quantity > 1 ? ` for ${mail.quantity} people` : ''}. ${mail.amountPaise ? `${rupees(mail.amountPaise)} received. ` : ''}Code ${mail.code}.`,
      'Show this QR code at the gate.',
    ],
    qr: mail.gateCode,
    button: { label: 'Open your ticket', url: mail.url },
    after: ['The QR code lets you in once, so do not post it anywhere.', ...(mail.event.contact ? [`Questions? Contact the organiser: ${reachable(mail.event.contact)}`] : [])],
  })
}

const PROBLEM_LINES: Record<Problem, (due: string, paid: string | null) => string> = {
  missing: (due) => `The organiser checked their bank statement and could not find your payment of ${due}. The number may have a typo, or the payment may not have gone through.`,
  short: (due, paid) => `The organiser received ${paid ?? 'less than the full amount'}, but the price is ${due}.`,
  reused: () => 'The payment number you gave was also given by someone else, and the money covers only one of you.',
  noref: (due) => `The organiser could not match your payment of ${due}, because the payment number is missing.`,
}

export function problemText(problem: Problem, duePaise: number, paidPaise: number | null) {
  return PROBLEM_LINES[problem](rupees(duePaise), paidPaise ? rupees(paidPaise) : null)
}

export function problemEmail(mail: { title: string; name: string; contact: string; url: string; problem: Problem; duePaise: number; paidPaise: number | null; until: Date | null }) {
  const title = plain(mail.title)
  return build(`Your payment for ${title} needs a look`, {
    heading: `Your payment for ${title} needs a look`,
    lines: [
      `Hi ${plain(mail.name, 60)}. ${problemText(mail.problem, mail.duePaise, mail.paidPaise)}`,
      'Open your page, compare the 12-digit number with the one in your UPI app, and correct it.',
      ...(mail.until ? [`Please do it by ${longDateTime(mail.until)}. After that your place can go to someone else.`] : []),
    ],
    button: { label: 'Check my payment', url: mail.url },
    after: mail.contact ? [`Questions? Contact the organiser: ${reachable(mail.contact)}`] : [],
  })
}

export function linksEmail(title: string, links: { code: string; ticket: string; url: string }[]) {
  const name = plain(title)
  return build(`Your registration for ${name}`, {
    heading: `Your registration for ${name}`,
    lines: ['Someone, hopefully you, asked for the links to your registrations. Keep them private.', ...links.map((l) => `${plain(l.ticket, 60)}, code ${l.code}: ${l.url}`)],
    ...(links.length === 1 ? { button: { label: 'Open my page', url: links[0]!.url } } : {}),
  })
}

export function upiChangedEmail(title: string, upiId: string, url: string) {
  const name = plain(title)
  return build(`The UPI ID for ${name} was changed`, {
    heading: 'Your UPI ID was changed',
    lines: [`New payments for ${name} now go to ${upiId}.`, 'If you made this change, there is nothing to do.'],
    button: { label: 'Review the event', url },
    after: ['If this was not you, change your password now and correct the UPI ID.'],
  })
}
