import { useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { longDateTime, shortDate, timeOf } from '../../../shared/dates.ts'
import { toCsv } from '../../../shared/engine/csv.ts'
import { rupees } from '../../../shared/engine/money.ts'
import { groupDigits } from '../../../shared/engine/refs.ts'
import type { ConfirmResult, OwnEvent, Problem as ProblemKind, Registration, RegistrationList, State } from '../../../shared/types.ts'
import { api, saveFile, whatsApp } from '../api.ts'
import { Qr, saveQr } from '../qr.tsx'
import { Chip, CopyButton, Dialog, ErrorText, Field, Loading, Problem, Shell, useAction, useApp, useLoad, useTitle } from '../ui.tsx'
import { StatusChip, VerifyNotice } from './events.tsx'

export const STATES: Record<State, { label: string; tone: 'good' | 'warn' | 'bad' | 'wait' | 'plain' }> = {
  checking: { label: 'To check', tone: 'wait' },
  confirmed: { label: 'Confirmed', tone: 'good' },
  problem: { label: 'Problem', tone: 'bad' },
  unpaid: { label: 'Not paid yet', tone: 'plain' },
  cancelled: { label: 'Cancelled', tone: 'plain' },
}

const PROBLEMS: Record<ProblemKind, string> = {
  missing: 'Not in the statement', short: 'Paid less', reused: 'Number used twice', noref: 'No usable number',
}

const pageLink = (token: string) => `${location.origin}/r/${token}`

export const question = (event: { title: string }, person: { name: string; token: string }, paidOn: string | null) =>
  `Hi ${person.name.split(' ')[0]}, this is about ${event.title}. The payment with your number ${
    paidOn ? `is from ${shortDate(paidOn)}, before you registered. Please check the number and correct it here: ${pageLink(person.token)}` : 'came from an account with another name. Whose account is it?'
  }`

export function reminder(event: { title: string }, person: { name: string; token: string; amountPaise: number; paidPaise: number | null }, state: State, problem: ProblemKind | null) {
  const hello = `Hi ${person.name.split(' ')[0]}, this is about ${event.title}.`
  const link = pageLink(person.token)
  if (state === 'confirmed') return `${hello} Your payment is confirmed. Your QR ticket is here: ${link}`
  if (state === 'unpaid') return `${hello} You registered, but we do not have your payment number yet. Pay ${rupees(person.amountPaise)} and enter the 12-digit number here: ${link}`
  if (problem === 'short') return `${hello} We received ${person.paidPaise ? rupees(person.paidPaise) : 'less than the full amount'}, but the price is ${rupees(person.amountPaise)}. Please pay the rest and add that payment number here: ${link}`
  if (problem === 'reused') return `${hello} The payment number you gave was also given by someone else. Please check your own payment and correct the number here: ${link}`
  if (problem) return `${hello} We could not find your payment of ${rupees(person.amountPaise)} in our bank statement. Please check the 12-digit number and correct it here: ${link}`
  return `${hello} Your page is here: ${link}`
}

export function Manage() {
  const { id = '' } = useParams()
  const event = useLoad<OwnEvent>(`/my/events/${id}`)
  const list = useLoad<RegistrationList>(`/my/events/${id}/registrations`)
  const note = (useLocation().state as { note?: string } | null)?.note
  useTitle(event.data?.title ?? '')
  const reload = async () => {
    await Promise.all([event.reload(), list.reload()])
  }
  if (event.error && !event.data) return <Shell><Problem error={event.error} retry={event.reload} /></Shell>
  if (!event.data) return <Shell><Loading /></Shell>
  return (
    <Shell>
      <VerifyNotice />
      {note && <p className="notice bad" role="alert">{note}</p>}
      <Head event={event.data} setEvent={event.setData} toCheck={list.data?.registrations.filter((r) => r.state === 'checking').length ?? 0} />
      {list.error && !list.data ? <Problem error={list.error} retry={list.reload} /> : list.data ? <People event={event.data} people={list.data.registrations} reload={reload} /> : <Loading />}
    </Shell>
  )
}

function Head({ event, setEvent, toCheck }: { event: OwnEvent; setEvent: (event: OwnEvent) => void; toCheck: number }) {
  const { busy, error, run } = useAction()
  const [dialog, setDialog] = useState<'' | 'share' | 'gate' | 'more'>('')
  const setStatus = (status: 'live' | 'closed') => run(async () => setEvent(await api<OwnEvent>(`/my/events/${event.id}/status`, 'POST', { status })))
  const paid = event.tickets.some((t) => t.pricePaise > 0)
  return (
    <header className="manage-head">
      <p><Link to="/app">My events</Link></p>
      <div className="title-row">
        <h1>{event.title}</h1>
        <StatusChip closed={event.closed} blocked={event.blocked} />
      </div>
      <p className="quiet">{longDateTime(event.startsAt)}{event.venue && `, ${event.venue}`}</p>
      {event.upiChangedAt && <p className="notice">The UPI ID was changed to {event.upiId} on {shortDate(event.upiChangedAt)}. If that was not you, change your password and correct it.</p>}
      {event.status === 'draft' ? (
        <div className="notice">
          <p><strong>This is a draft.</strong> Look at the page the way people will see it, then publish it.</p>
          <div className="actions">
            <button type="button" className="button primary" disabled={busy} onClick={() => setStatus('live')}>Publish</button>
            <Link className="button" to={`/e/${event.slug}`}>See the page</Link>
            <Link className="button" to={`/app/events/${event.id}/edit`}>Edit</Link>
          </div>
        </div>
      ) : (
        <div className="actions">
          {paid && <Link className="button primary" to={`/app/events/${event.id}/check`}>{toCheck ? `Check ${toCheck} ${toCheck === 1 ? 'payment' : 'payments'}` : 'Check payments'}</Link>}
          <button type="button" className={paid ? 'button' : 'button primary'} onClick={() => setDialog('share')}>Share</button>
          <button type="button" className="button" onClick={() => setDialog('gate')}>Gate</button>
          <Link className="button" to={`/app/events/${event.id}/edit`}>Edit</Link>
          <button type="button" className="button" onClick={() => setDialog('more')}>More</button>
        </div>
      )}
      {dialog !== 'more' && <ErrorText>{error}</ErrorText>}
      {event.lastCheck && <p className="quiet">Last checked {shortDate(event.lastCheck.at)}, {timeOf(event.lastCheck.at)}{event.lastCheck.coveredTo && `, with a statement up to ${shortDate(event.lastCheck.coveredTo)}`}.</p>}
      {dialog === 'share' && <Share event={event} onClose={() => setDialog('')} />}
      {dialog === 'gate' && <GateLink event={event} setEvent={setEvent} onClose={() => setDialog('')} />}
      {dialog === 'more' && <More event={event} busy={busy} error={error} setStatus={setStatus} onClose={() => setDialog('')} />}
    </header>
  )
}

function Share({ event, onClose }: { event: OwnEvent; onClose: () => void }) {
  const { error, run } = useAction()
  const link = `${location.origin}/e/${event.slug}`
  const text = `${event.title}\n${longDateTime(event.startsAt)}${event.venue ? `, ${event.venue}` : ''}\nRegister here: ${link}`
  return (
    <Dialog title="Share the event" onClose={onClose}>
      <p className="copy-line"><span>{link}</span><CopyButton text={link}>Copy</CopyButton></p>
      <div className="actions">
        <a className="button primary" href={whatsApp('', text)} target="_blank" rel="noreferrer">Send on WhatsApp</a>
        <Link className="button" to={`/e/${event.slug}`}>Open the page</Link>
      </div>
      <div className="share-qr">
        <Qr text={link} label="QR code of the event page" />
        <div>
          <p>Print this QR code on your posters.</p>
          <button type="button" className="button small" onClick={() => run(() => saveQr(link, `${event.slug}.png`, [event.title, 'Scan to register']))}>Save as picture</button>
          <ErrorText>{error}</ErrorText>
        </div>
      </div>
    </Dialog>
  )
}

function GateLink({ event, setEvent, onClose }: { event: OwnEvent; setEvent: (event: OwnEvent) => void; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const link = `${location.origin}/gate/${event.gateToken}`
  return (
    <Dialog title="Gate" onClose={onClose}>
      <p>Send this link to the volunteers at the gate. It opens a scanner in their phone browser. They need no account, and they see names and tickets, but no phone numbers or emails.</p>
      <p className="copy-line"><span>{link}</span><CopyButton text={link}>Copy</CopyButton></p>
      <div className="actions">
        <a className="button primary" href={whatsApp('', `Gate scanner for ${event.title}: ${link}`)} target="_blank" rel="noreferrer">Send on WhatsApp</a>
        <a className="button" href={link} target="_blank" rel="noreferrer">Open the scanner</a>
      </div>
      <p className="quiet">Did the link reach the wrong person? <button type="button" className="link" disabled={busy} onClick={() => run(async () => setEvent(await api<OwnEvent>(`/my/events/${event.id}/gate`, 'POST')))}>Make a new link</button>. The old one stops working.</p>
      <ErrorText>{error}</ErrorText>
    </Dialog>
  )
}

function More({ event, busy, error, setStatus, onClose }: { event: OwnEvent; busy: boolean; error: string; setStatus: (status: 'live' | 'closed') => Promise<boolean>; onClose: () => void }) {
  const navigate = useNavigate()
  const remove = useAction()
  const [name, setName] = useState('')
  return (
    <Dialog title="More" onClose={onClose}>
      <div className="stack">
        {event.closed === null ? (
          <button type="button" className="button" disabled={busy} onClick={() => setStatus('closed').then((ok) => ok && onClose())}>Close registration</button>
        ) : (
          <button type="button" className="button" disabled={busy} onClick={() => setStatus('live').then((ok) => ok && onClose())}>Open registration again</button>
        )}
        <ErrorText>{error}</ErrorText>
        <p className="quiet">Registrations are deleted on {shortDate(event.deleteOn)} {event.deleteOn.slice(0, 4)}, 180 days after the event. Download the list before that if you need it.</p>
      </div>
      <details className="danger">
        <summary>Delete this event</summary>
        <p>All registrations and tickets are deleted, and the QR codes stop working. It cannot be undone.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void remove.run(async () => {
              await api(`/my/events/${event.id}`, 'DELETE')
              navigate('/app')
            })
          }}
        >
          <Field label={`Type “${event.title}” to delete it`} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          <ErrorText>{remove.error}</ErrorText>
          <button className="button bad" disabled={remove.busy || name.trim() !== event.title}>Delete the event</button>
        </form>
      </details>
    </Dialog>
  )
}

const TABS: (State | 'all')[] = ['all', 'checking', 'problem', 'unpaid', 'confirmed', 'cancelled']

function People({ event, people, reload }: { event: OwnEvent; people: Registration[]; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<State | 'all'>('all')
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<number | null>(null)
  const [limit, setLimit] = useState(100)
  const tickets = useMemo(() => new Map(event.tickets.map((t) => [t.id, t])), [event.tickets])
  const count = (state: State | 'all') => (state === 'all' ? people.length : people.filter((r) => r.state === state).length)
  const text = query.trim().toLowerCase()
  const digits = text.replace(/\D/g, '')
  const list = people
    .filter((r) => tab === 'all' || r.state === tab)
    .filter((r) => !text || r.name.toLowerCase().includes(text) || r.email.includes(text) || r.code.toLowerCase().includes(text) || (digits.length >= 4 && [r.phone, ...r.refs].some((n) => n.includes(digits))))
    .toReversed()
  const collected = people.filter((r) => r.state === 'confirmed').reduce((sum, r) => sum + r.amountPaise, 0)
  const open = people.find((r) => r.id === openId)
  const full = event.tickets.filter((t) => !t.archived && t.seats !== null)
  const undelivered = people.filter((r) => r.state === 'confirmed' && r.mail === 'failed').length

  const download = () => {
    const rows = people.map((r) => [
      r.code, r.name, r.email, r.phone, tickets.get(r.ticketId)?.name ?? '', r.quantity, r.amountPaise / 100, STATES[r.state].label, r.problem ? PROBLEMS[r.problem] : '',
      r.refs.map((ref) => `'${ref}`).join(' '), r.paidPaise === null ? '' : r.paidPaise / 100, r.paidOn ?? '', r.payerName, r.entered, longDateTime(r.createdAt), ...event.questions.map((q) => r.answers[q.id] ?? ''),
    ])
    const titles = ['Code', 'Name', 'Email', 'Phone', 'Ticket', 'People', 'Amount', 'State', 'Problem', 'Payment numbers', 'Found in statement', 'Paid on', 'Paid by', 'Inside', 'Registered', ...event.questions.map((q) => q.label)]
    saveFile(`${event.slug}.csv`, toCsv([titles, ...rows]), 'text/csv;charset=utf-8')
  }

  if (!people.length) {
    return (
      <div className="empty">
        <h2>{event.status === 'draft' ? 'Registrations will appear here' : 'Nobody has registered yet'}</h2>
        <p>{event.status === 'draft' ? 'Publish the event, then share its link.' : 'Share the link in your WhatsApp groups. New registrations appear here.'}</p>
      </div>
    )
  }
  return (
    <section aria-label="Registrations">
      <p className="facts">
        <span><strong>{rupees(collected)}</strong> confirmed</span>
        {full.map((t) => <span key={t.id} className={t.taken > t.seats! ? 'over' : ''}><strong>{t.taken}</strong> of {t.seats} seats taken, {t.name}</span>)}
      </p>
      {undelivered > 0 && <p className="warning">{undelivered} {undelivered === 1 ? 'ticket' : 'tickets'} could not be delivered by email. Open the person, correct the address and send it again, or use WhatsApp.</p>}
      <div className="tabs" role="group" aria-label="Show">
        {TABS.filter((state) => state === 'all' || count(state) > 0).map((state) => (
          <button key={state} type="button" aria-pressed={tab === state} onClick={() => setTab(state)}>{state === 'all' ? 'All' : STATES[state].label} <span>{count(state)}</span></button>
        ))}
      </div>
      <div className="tools">
        <input type="search" aria-label="Search registrations" placeholder="Search name, phone, number or code" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="button" className="button small" onClick={download}>Download CSV</button>
      </div>
      <ul className="people">
        {list.slice(0, limit).map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => setOpenId(r.id)}>
              <span className="p-name"><strong>{r.name}</strong><small>{r.phone}</small></span>
              <span className="p-ticket">{tickets.get(r.ticketId)?.name}{r.quantity > 1 && ` × ${r.quantity}`}<small>{r.amountPaise ? rupees(r.amountPaise) : 'Free'}</small></span>
              <span className="p-ref number">{r.refs.length ? groupDigits(r.refs.at(-1)!) : ''}{r.refs.length > 1 && <small>and {r.refs.length - 1} more</small>}</span>
              <span className="p-state"><Chip tone={STATES[r.state].tone}>{r.problem ? PROBLEMS[r.problem] : STATES[r.state].label}</Chip>{r.entered > 0 ? <small>{r.entered === r.quantity ? 'Inside' : `${r.entered} inside`}</small> : r.state === 'confirmed' && r.mail === 'failed' && <small>Email not delivered</small>}</span>
            </button>
          </li>
        ))}
      </ul>
      {!list.length && <p className="quiet">Nobody matches this.</p>}
      {list.length > limit && <button type="button" className="button" onClick={() => setLimit(limit + 200)}>Show more</button>}
      {open && <Person key={open.id} event={event} person={open} reload={reload} onClose={() => setOpenId(null)} />}
    </section>
  )
}

const MAIL: Record<'queued' | 'sent' | 'failed', string> = { queued: 'Waiting to be sent', sent: 'Sent', failed: 'Not delivered. Check the address.' }

const HISTORY: Record<string, string> = {
  registered: 'Registered', 'payment-given': 'Gave payment number', 'payment-removed': 'Removed payment number', confirmed: 'Confirmed', problem: 'Marked as a problem',
  cancel: 'Cancelled', restore: 'Restored', unconfirm: 'Confirmation undone',
}

function Person({ event, person, reload, onClose }: { event: OwnEvent; person: Registration; reload: () => Promise<void>; onClose: () => void }) {
  const { info } = useApp()
  const { busy, error, run } = useAction()
  const history = useLoad<{ kind: string; detail: string; at: string }[]>(`/my/registrations/${person.id}/history`)
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ name: person.name, email: person.email, phone: person.phone })
  const [sure, setSure] = useState(false)
  const ticket = event.tickets.find((t) => t.id === person.ticketId)
  const act = (work: () => Promise<unknown>) =>
    run(async () => {
      await work()
      await Promise.all([reload(), history.reload()])
      setSure(false)
    })
  const change = (action: 'cancel' | 'restore' | 'unconfirm') => act(() => api(`/my/events/${event.id}/change`, 'POST', { action, ids: [person.id] }))
  const confirmByHand = () =>
    act(async () => {
      const result = await api<ConfirmResult>(`/my/events/${event.id}/confirm`, 'POST', { how: 'manual', items: [{ id: person.id, payments: [], paidPaise: null, paidOn: null }] })
      if (result.waiting) throw new Error('The free limit of this event is reached. Open “Check payments” to get a pass.')
      if (result.full.length) throw new Error(`No seats are left for ${result.full[0]!.ticket}. Raise the number of seats under Edit first.`)
    })
  const sendTicket = () =>
    act(async () => {
      const { mailed } = await api<{ mailed: number }>(`/my/events/${event.id}/tickets`, 'POST', { ids: [person.id] })
      if (!mailed) throw new Error('Not sent. This address, or your account, had too many emails today. Use WhatsApp, or try again tomorrow.')
    })
  const open = ['unpaid', 'checking', 'problem'].includes(person.state)

  return (
    <Dialog title={person.name} onClose={onClose}>
      <p><Chip tone={STATES[person.state].tone}>{person.problem ? PROBLEMS[person.problem] : STATES[person.state].label}</Chip></p>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void act(async () => {
              await api(`/my/registrations/${person.id}`, 'PUT', form)
              setEditing(false)
            })
          }}
        >
          <Field label="Name" required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Field label="Phone" type="tel" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <Field label="Email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <div className="actions"><button className="button primary" disabled={busy}>Save</button><button type="button" className="button" onClick={() => setEditing(false)}>Cancel</button></div>
        </form>
      ) : (
        <dl className="details">
          <div><dt>Ticket</dt><dd>{ticket?.name}{person.quantity > 1 && ` for ${person.quantity} people`}, {person.amountPaise ? rupees(person.amountPaise) : 'free'}</dd></div>
          <div><dt>Phone</dt><dd><a href={`tel:${person.phone}`}>{person.phone}</a></dd></div>
          <div><dt>Email</dt><dd>{person.email}</dd></div>
          <div><dt>Code</dt><dd>{person.code}</dd></div>
          {person.refs.length > 0 && <div><dt>Payment number</dt><dd>{person.refs.map((ref) => <span key={ref} className="number block">{groupDigits(ref)}</span>)}</dd></div>}
          {person.payerName && <div><dt>Paid by</dt><dd>{person.payerName}</dd></div>}
          {person.confirmedHow === 'statement' && <div><dt>In the statement</dt><dd>{person.paidPaise !== null && rupees(person.paidPaise)}{person.paidOn && ` on ${shortDate(person.paidOn)}`}</dd></div>}
          {person.confirmedHow === 'manual' && <div><dt>Confirmed</dt><dd>By hand</dd></div>}
          {person.state === 'confirmed' && person.mail && <div><dt>Ticket by email</dt><dd>{MAIL[person.mail]}</dd></div>}
          {event.questions.filter((q) => person.answers[q.id]).map((q) => <div key={q.id}><dt>{q.label}</dt><dd>{person.answers[q.id]}</dd></div>)}
        </dl>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="actions">
        <a className="button" href={whatsApp(person.phone, reminder(event, person, person.state, person.problem))} target="_blank" rel="noreferrer">WhatsApp</a>
        <CopyButton className="button" text={pageLink(person.token)}>Copy their link</CopyButton>
        {info.mail && person.state === 'confirmed' && person.mail !== 'queued' && !editing && <button type="button" className="button" disabled={busy} onClick={sendTicket}>{person.mail ? 'Send the ticket again' : 'Email the ticket'}</button>}
        {!editing && <button type="button" className="button" onClick={() => setEditing(true)}>Edit</button>}
      </div>
      <div className="actions">
        {open && !sure && <button type="button" className="button" disabled={busy} onClick={() => setSure(true)}>Confirm by hand</button>}
        {open && sure && <button type="button" className="button primary" disabled={busy} onClick={confirmByHand}>Yes, I got {person.amountPaise ? rupees(person.amountPaise) : 'it'}</button>}
        {person.state === 'confirmed' && person.amountPaise > 0 && person.entered === 0 && <button type="button" className="button" disabled={busy} onClick={() => change('unconfirm')}>Undo confirmation</button>}
        {person.state !== 'cancelled' && person.entered === 0 && <button type="button" className="button" disabled={busy} onClick={() => change('cancel')}>Cancel registration</button>}
        {person.state === 'cancelled' && <button type="button" className="button" disabled={busy} onClick={() => change('restore')}>Restore</button>}
      </div>
      {history.data && (
        <details>
          <summary>History</summary>
          <ul className="history">{history.data.map((h, i) => <li key={i}><span>{HISTORY[h.kind] ?? h.kind}{h.detail && `, ${h.kind === 'problem' ? PROBLEMS[h.detail as ProblemKind]?.toLowerCase() : h.detail}`}</span><small>{longDateTime(h.at)}</small></li>)}</ul>
        </details>
      )}
    </Dialog>
  )
}
