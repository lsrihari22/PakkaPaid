import { useEffect, useState } from 'react'
import { useParams } from 'react-router'
import { longDateTime, timeOf } from '../../../shared/dates.ts'
import { rupees } from '../../../shared/engine/money.ts'
import { groupDigits } from '../../../shared/engine/refs.ts'
import type { Problem as ProblemKind, TicketPage } from '../../../shared/types.ts'
import { api, rememberRegistration, whatsApp } from '../api.ts'
import { PayBox } from '../pay.tsx'
import { Qr, saveQr } from '../qr.tsx'
import { Stamp } from '../stamp.tsx'
import { CopyButton, ErrorText, Field, Loading, Problem, Shell, useAction, useLoad, useTitle } from '../ui.tsx'
import { eventLine } from './event.tsx'

const WHAT_TO_DO: Record<ProblemKind, (page: TicketPage) => string> = {
  missing: (p) => `Your payment of ${rupees(p.amountPaise)} was not in the organiser’s bank statement. Compare the number below with the one in your UPI app, and send the right one. If your app says the payment failed, pay again.`,
  short: (p) => `${p.paidPaise ? rupees(p.paidPaise) : 'Less than the full amount'} arrived, but the price is ${rupees(p.amountPaise)}. Pay the rest and add that payment number too.`,
  reused: () => 'Someone else gave the same payment number, and the money covers only one of you. If this is your own payment, send the number again and write whose account paid. If not, send the right number.',
  noref: (p) => `Your payment of ${rupees(p.amountPaise)} could not be matched. Add the 12-digit payment number from your UPI app.`,
}

export function TicketView() {
  const { token = '' } = useParams()
  const { data: page, error, reload, setData } = useLoad<TicketPage>(`/registrations/${token}`)
  useTitle(page ? `${page.event.title}, ${page.name}` : '')
  const every = !page || page.state === 'confirmed' || page.state === 'cancelled' ? 0 : page.state === 'checking' ? 20_000 : 60_000
  useEffect(() => {
    if (page) rememberRegistration(page.event.slug, token, page.name)
  }, [page, token])
  useEffect(() => {
    if (!every) return
    const timer = setInterval(() => document.visibilityState === 'visible' && void reload(), every)
    const onShow = () => document.visibilityState === 'visible' && void reload()
    document.addEventListener('visibilitychange', onShow)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [every, reload])

  if (error && !page) return <Shell plain><Problem error={error} retry={reload} /></Shell>
  if (!page) return <Shell plain><Loading /></Shell>
  return (
    <Shell plain>
      {page.state === 'confirmed' ? <Ticket page={page} /> : <Payment page={page} token={token} setPage={setData} />}
      <KeepLink page={page} />
    </Shell>
  )
}

function Ticket({ page }: { page: TicketPage }) {
  const { error, run } = useAction()
  const inside = page.entered >= page.quantity
  return (
    <>
      <article className="ticket" aria-label="Your ticket">
        <div className="ticket-top">
          <h1>{page.event.title}</h1>
          <p>{eventLine(page.event)}</p>
        </div>
        <div className="ticket-code">
          <Qr text={page.gateCode!} label="Entry QR code" />
          <Stamp under="पक्का" size={132} land />
        </div>
        <dl>
          <div><dt>Name</dt><dd>{page.name}</dd></div>
          <div><dt>Ticket</dt><dd>{page.ticket}</dd></div>
          <div><dt>People</dt><dd>{page.quantity}</dd></div>
          <div><dt>Code</dt><dd>{page.code}</dd></div>
        </dl>
      </article>
      <div className="ticket-help">
        {page.entered > 0 && <p className="notice">{inside ? 'This ticket has been used.' : `${page.entered} of ${page.quantity} people are inside.`}</p>}
        <p>Show this QR code at the gate. It works once, so do not post or forward it.</p>
        <button type="button" className="button" onClick={() => run(() => saveQr(page.gateCode!, `ticket-${page.code}.png`, [page.event.title, `${page.name}, ${page.ticket}`, page.code]))}>Save as picture</button>
        <ErrorText>{error}</ErrorText>
      </div>
    </>
  )
}

function Payment({ page, token, setPage }: { page: TicketPage; token: string; setPage: (page: TicketPage) => void }) {
  const { event, pay } = page
  if (page.state === 'cancelled') {
    return (
      <div className="card">
        <h1>This registration was cancelled</h1>
        <p>{event.title}, {page.name}.</p>
        <p>If you paid, ask the organiser{event.contact ? `: ${event.contact}` : ''}.</p>
      </div>
    )
  }
  const checking = page.state === 'checking'
  const late = page.soldOut || page.closed
  const ask = event.contact ? `: ${event.contact}` : ''
  return (
    <>
      <header className="page-head">
        <p className="quiet">{event.title}</p>
        <h1>{checking ? 'Your payment is being checked' : page.state === 'problem' ? 'Your payment needs a look' : page.soldOut ? 'All seats are taken' : page.closed ? 'Registration is closed' : page.retyping ? 'Enter the right payment number' : `Pay ${rupees(page.amountPaise)}`}</h1>
        <p>{page.name}, {page.ticket}{page.quantity > 1 && ` for ${page.quantity} people`}</p>
      </header>
      {checking && !page.soldOut && (
        <p className="notice" role="status">
          The organiser compares your number with the bank statement. This can take a day or two. Your QR ticket then appears on this page{event.contact ? '' : '.'}{event.contact && `, and you can ask ${event.contact} if you are in a hurry.`}
        </p>
      )}
      {page.state === 'problem' && (
        <div className="notice bad" role="alert">
          <p>{WHAT_TO_DO[page.problem!](page)}</p>
          {page.heldUntil && <p>Please do it by {longDateTime(page.heldUntil)}. After that your place can go to someone else.</p>}
          {event.contact && <p>Questions? Ask the organiser{ask}.</p>}
        </div>
      )}
      {page.retyping && !late && <p className="notice"><strong>Already paid? Do not pay again.</strong> Enter the right number below.{page.heldUntil && ` Your seat is kept until ${timeOf(page.heldUntil)}.`}</p>}
      {late ? (
        <p className="notice bad" role="alert">
          {page.state === 'unpaid' ? (
            <><strong>Do not pay now.</strong> You did not finish within an hour, and {page.soldOut ? 'the last seats went to other people' : 'registration has closed since'}. If you already paid, enter the number below and contact the organiser{ask}.</>
          ) : (
            <><strong>All seats are taken.</strong> {checking ? 'Your payment number came after your hour was over, so your seat went to someone else.' : 'Your seat went to someone else in the meantime. Do not pay again.'} Contact the organiser for a seat or your money back{ask}.</>
          )}
        </p>
      ) : (
        page.state === 'unpaid' && !page.retyping && (
          <section className="card">
            <h2>1. Pay {pay.payeeName}</h2>
            {page.lapsed && <p className="notice bad"><strong>Your seat is no longer reserved.</strong> There are still seats. If you pay now, enter the number at once, or the last seat may go to someone else.</p>}
            {page.heldUntil && <p>Your seat is kept until {timeOf(page.heldUntil)}. Enter the payment number below before then.</p>}
            <PayBox upiId={pay.upiId} payeeName={pay.payeeName} paise={page.amountPaise} note={page.code} business={pay.business} />
          </section>
        )
      )}
      <PaymentNumber page={page} token={token} setPage={setPage} />
      {(page.state === 'problem' || page.retyping) && !late && (
        <details className="card">
          <summary>{page.retyping ? 'I have not paid yet' : `Pay ${page.problem === 'short' ? 'the rest' : 'again'}`}</summary>
          <PayBox upiId={pay.upiId} payeeName={pay.payeeName} paise={page.problem === 'short' && page.paidPaise ? Math.max(100, page.amountPaise - page.paidPaise) : page.amountPaise} note={page.code} business={pay.business} />
        </details>
      )}
    </>
  )
}

function PaymentNumber({ page, token, setPage }: { page: TicketPage; token: string; setPage: (page: TicketPage) => void }) {
  const { busy, error, run } = useAction()
  const [ref, setRef] = useState('')
  const [payer, setPayer] = useState(page.payerName)
  const [adding, setAdding] = useState(false)
  const open = !page.refs.length || adding || page.state === 'problem'
  const digits = ref.replace(/\D/g, '')
  const onlyDigits = /^[\d\s]*$/.test(ref)

  const send = () =>
    run(async () => {
      setPage(await api<TicketPage>(`/registrations/${token}/payments`, 'POST', { ref, payerName: payer }))
      setRef('')
      setAdding(false)
    })

  return (
    <section className="card">
      <h2>{page.refs.length ? 'Payment numbers you gave' : page.soldOut || page.closed ? 'Already paid?' : page.retyping ? 'Payment number' : '2. Enter the payment number'}</h2>
      {page.refs.length > 0 && (
        <ul className="refs">
          {page.refs.map((one) => (
            <li key={one}>
              <span className="number">{groupDigits(one)}</span>
              <button type="button" className="link" disabled={busy} onClick={() => run(async () => setPage(await api<TicketPage>(`/registrations/${token}/payments/${one}`, 'DELETE')))}>Remove<span className="hidden"> {one}</span></button>
            </li>
          ))}
        </ul>
      )}
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <Field
            label="12-digit UPI number"
            hint={onlyDigits && digits.length > 0 && digits.length !== 12 ? `${digits.length} of 12 digits` : 'Also called UTR, UPI Ref No. or UPI transaction ID.'}
            className="number"
            inputMode="numeric"
            autoComplete="off"
            required
            maxLength={60}
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            onBlur={() => digits.length === 12 && onlyDigits && setRef(groupDigits(digits))}
          />
          <Where />
          <Field label="Name on the paying account" optional maxLength={80} hint="Only if someone else paid for you, like a parent or friend." value={payer} onChange={(e) => setPayer(e.target.value)} />
          <ErrorText>{error}</ErrorText>
          <button className="button primary block" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button>
        </form>
      ) : (
        <>
          <ErrorText>{error}</ErrorText>
          <button type="button" className="link" onClick={() => setAdding(true)}>Add another number</button>
        </>
      )}
    </section>
  )
}

const APPS: [string, string][] = [
  ['Google Pay', 'Open the payment. Copy “UPI transaction ID”. Not the Google transaction ID that starts with letters.'],
  ['PhonePe', 'Open History, then the payment. Copy “UTR”. Not the transaction ID that starts with T.'],
  ['Paytm', 'Open Balance & History, then the payment. Copy “UPI Ref No.”.'],
  ['BHIM, bank apps and others', 'Open the payment in your history. Look for UPI Ref, RRN or UTR with exactly 12 digits.'],
]

const Where = () => (
  <details className="where">
    <summary>Where do I find it?</summary>
    <dl>{APPS.map(([app, text]) => <div key={app}><dt>{app}</dt><dd>{text}</dd></div>)}</dl>
  </details>
)

function KeepLink({ page }: { page: TicketPage }) {
  const link = location.href
  return (
    <section className="keep">
      <h2>Keep this page</h2>
      <p>{page.state === 'confirmed' ? 'Your ticket stays here.' : 'Your ticket will appear here.'} The link is private, so send it only to yourself.</p>
      <div className="actions">
        <CopyButton text={link} className="button">Copy the link</CopyButton>
        <a className="button" href={whatsApp('', `My page for ${page.event.title}: ${link}`)} target="_blank" rel="noreferrer">Send to my WhatsApp</a>
      </div>
      <p className="quiet">Code {page.code}. The organiser can find you with it.</p>
    </section>
  )
}
