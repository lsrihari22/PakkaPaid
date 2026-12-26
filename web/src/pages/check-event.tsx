import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { indiaDay, shortDate } from '../../../shared/dates.ts'
import { doubtful, evidenceOf, match, type Result, type UsedElsewhere, type Verdict } from '../../../shared/engine/match.ts'
import { rupees } from '../../../shared/engine/money.ts'
import type { Statement } from '../../../shared/engine/statement.ts'
import type { ConfirmItem, ConfirmResult, OwnEvent, PassInfo, Problem as ProblemKind, Registration, RegistrationList } from '../../../shared/types.ts'
import { api, whatsApp } from '../api.ts'
import { Results, StatementInput, type PersonClaim } from '../check.tsx'
import { PayBox } from '../pay.tsx'
import { Chip, ErrorText, Field, Loading, Problem, Shell, useAction, useApp, useLoad, useTitle } from '../ui.tsx'
import { question, reminder } from './manage.tsx'

interface EventClaim extends PersonClaim {
  person: Registration
}

const toClaim = (person: Registration): EventClaim => ({
  id: String(person.id), name: person.name, payer: person.payerName, due: person.amountPaise, person, settled: person.state === 'confirmed', codes: [person.code],
  refs: person.state === 'confirmed' && person.confirmedRefs.length ? person.confirmedRefs : person.refs,
  on: person.claimedAt ? indiaDay(person.claimedAt) : null, since: indiaDay(person.createdAt),
})

const spentByCancelled = (people: Registration[]): UsedElsewhere[] =>
  people
    .filter((person) => person.state === 'cancelled' && person.confirmedAt !== null && person.amountPaise > 0)
    .flatMap((person) => (person.confirmedRefs.length ? person.confirmedRefs : person.refs).map((ref) => ({ ref, paise: person.amountPaise, where: `${person.name}, whose registration was cancelled` })))

const ASKABLE: Partial<Record<Verdict, ProblemKind>> = { missing: 'missing', short: 'short', reused: 'reused', noref: 'noref' }

export function CheckEvent() {
  const { id = '' } = useParams()
  const today = indiaDay()
  const { info } = useApp()
  const event = useLoad<OwnEvent>(`/my/events/${id}`)
  const list = useLoad<RegistrationList>(`/my/events/${id}/registrations`)
  const [statement, setStatement] = useState<Statement | null>(null)
  const [message, setMessage] = useState('')
  const [waiting, setWaiting] = useState(0)
  const { busy, error, run } = useAction()
  const saved = useRef<Statement | null>(null)
  const news = useRef<HTMLParagraphElement>(null)
  useTitle(event.data ? `Check payments, ${event.data.title}` : 'Check payments')

  const claims = useMemo(() => (list.data?.registrations ?? []).filter((r) => r.state !== 'cancelled' && r.amountPaise > 0).map(toClaim), [list.data])
  const outcome = useMemo(
    () => (statement && list.data ? match(claims, statement, [...list.data.usedElsewhere, ...spentByCancelled(list.data.registrations)], today) : null),
    [claims, statement, list.data, today],
  )

  useEffect(() => {
    if (!statement || !outcome || saved.current === statement) return
    saved.current = statement
    const summary: Record<string, number> = {}
    for (const { verdict } of outcome.results) summary[verdict] = (summary[verdict] ?? 0) + 1
    void api(`/my/events/${id}/checks`, 'POST', { coveredTo: statement.coveredTo, paymentsRead: statement.rows.length, summary }).catch(() => undefined)
  }, [statement, outcome, id])

  useEffect(() => {
    if (message) news.current?.scrollIntoView({ block: 'center' })
  }, [message])

  if (event.error && !event.data) return <Shell><Problem error={event.error} retry={event.reload} /></Shell>
  if (list.error && !list.data) return <Shell><Problem error={list.error} retry={list.reload} /></Shell>
  if (!event.data || !list.data) return <Shell><Loading /></Shell>
  const own = event.data
  const open = claims.filter((claim) => !claim.settled)
  const claimed = open.filter((claim) => claim.person.state !== 'unpaid').length

  const toItem = (claim: EventClaim, result: Result): ConfirmItem => {
    const rows = result.rows.map((row) => statement!.rows[row]!).filter((row) => row.side !== 'debit')
    return {
      id: claim.person.id, refs: [...new Set(rows.flatMap(evidenceOf))].slice(0, 20),
      paidPaise: result.sharedWith.length || result.verdict === 'reused' ? result.due : result.paid || null, paidOn: rows.at(-1)?.date ?? null,
    }
  }

  const confirm = (picked: { claim: EventClaim; result: Result }[]) =>
    run(async () => {
      const result = await api<ConfirmResult>(`/my/events/${id}/confirm`, 'POST', { how: 'statement', items: picked.map(({ claim, result }) => toItem(claim, result)) })
      const n = result.confirmed.length
      setMessage(n ? `${n} ${n === 1 ? 'person' : 'people'} confirmed. ${info.mail ? 'Their tickets are on the way by email.' : 'Their tickets are on their pages now.'}` : '')
      setWaiting(result.waiting)
      await Promise.all([list.reload(), event.reload()])
    })

  const ask = (verdict: Verdict, picked: { claim: EventClaim; result: Result }[]) =>
    run(async () => {
      const problem = ASKABLE[verdict]!
      await api(`/my/events/${id}/problems`, 'POST', { items: picked.map(({ claim, result }) => ({ id: claim.person.id, problem, paidPaise: verdict === 'short' ? result.paid : null })) })
      setMessage(`${picked.length} ${picked.length === 1 ? 'person sees' : 'people see'} on their page what to correct${info.mail ? ', and got an email' : '. You can also send them a WhatsApp message'}.`)
      await list.reload()
    })

  const unlocked = async () => {
    setWaiting(0)
    setMessage('The free limit is gone for this event. You can confirm the rest now.')
    await event.reload()
  }

  const asked = (claim: EventClaim, verdict: Verdict) => claim.person.state === 'problem' && claim.person.problem === ASKABLE[verdict]

  return (
    <Shell>
      <p><Link to={`/app/events/${id}`}>{own.title}</Link></p>
      <h1>Check payments</h1>
      <p className="lead">
        {claimed ? `${claimed} ${claimed === 1 ? 'person says' : 'people say'} they paid.` : 'Nobody is waiting for a check right now.'} Add the statement of {own.upiId || 'your account'} to see whose money arrived.
        {own.lastCheck?.coveredTo && ` Your last one went up to ${shortDate(own.lastCheck.coveredTo)}.`}
      </p>
      <StatementInput
        onChange={(next) => {
          setStatement(next)
          setMessage('')
        }}
      />
      <p className="live" role="status" ref={news}>{message}</p>
      {(waiting > 0 || own.pass === 'waiting') && own.pass !== 'claimed' && own.pass !== 'verified' && <Pass event={own} waiting={waiting} onDone={unlocked} />}
      <ErrorText>{error}</ErrorText>
      {outcome && (
        <Results
          claims={claims}
          outcome={outcome}
          statement={statement!}
          prices={own.tickets.map((t) => t.pricePaise)}
          shown={(claim, result) => claim.person.state !== 'unpaid' || ['paid', 'likely', 'reused', 'short'].includes(result.verdict)}
          counted={(claim, result) => claim.person.state !== 'unpaid' || result.verdict === 'paid'}
          about={(claim) => (claim.person.state === 'unpaid' ? <Chip tone="plain">Did not send a number</Chip> : claim.person.payerName ? <span className="quiet">Paid by {claim.person.payerName}</span> : null)}
          groupAction={(verdict, all) => {
            if (verdict === 'paid') {
              const fitting = all.filter(({ result }) => !doubtful(result))
              const mixed = fitting.length > 0 && fitting.length < all.length
              return (
                <div className="actions">
                  {mixed && <button type="button" className="button primary" disabled={busy} onClick={() => confirm(fitting)}>Confirm {fitting.length}, leave {all.length - fitting.length}</button>}
                  <button type="button" className={mixed ? 'button' : 'button primary'} disabled={busy} onClick={() => confirm(all)}>Confirm {all.length === 1 ? 'this person' : `all ${all.length}`}</button>
                </div>
              )
            }
            const problem = ASKABLE[verdict]
            const rest = all.filter(({ claim, result }) => !asked(claim, verdict) && result.owner !== claim.id)
            return problem && rest.length > 0 ? <button type="button" className="button" disabled={busy} onClick={() => ask(verdict, rest)}>Ask {rest.length === 1 ? 'them' : `all ${rest.length}`} to fix it</button> : null
          }}
          rowAction={(verdict, claim, result) => verdict === 'paid' ? doubtful(result) && (
            <>
              <button type="button" className="button small" disabled={busy} onClick={() => confirm([{ claim, result }])}>Confirm</button>
              <a className="button small" href={whatsApp(claim.person.phone, question(own, claim.person, result.otherName ? null : statement!.rows[result.rows[0]!]!.date))} target="_blank" rel="noreferrer">WhatsApp</a>
            </>
          ) : (
            <>
              {(verdict === 'likely' || verdict === 'reused') && <button type="button" className="button small" disabled={busy} onClick={() => confirm([{ claim, result }])}>{verdict === 'likely' ? 'Yes, confirm' : result.owner && result.owner !== claim.id ? 'Confirm anyway' : 'Confirm this one'}</button>}
              {verdict !== 'outside' && result.owner !== claim.id && <a className="button small" href={whatsApp(claim.person.phone, reminder(own, { ...claim.person, paidPaise: result.paid }, 'problem', ASKABLE[verdict] ?? 'missing'))} target="_blank" rel="noreferrer">WhatsApp</a>}
              {asked(claim, verdict) && <Chip tone="plain">Already asked</Chip>}
            </>
          )}
        />
      )}
    </Shell>
  )
}

function Pass({ event, waiting, onDone }: { event: OwnEvent; waiting: number; onDone: () => Promise<void> }) {
  const { data: info, error } = useLoad<PassInfo>(`/my/events/${event.id}/pass`)
  const { busy, error: failed, run } = useAction()
  const [ref, setRef] = useState('')
  if (event.pass === 'waiting') return <p className="notice">Your payment for the event pass is being checked. You can confirm more people once it is verified.</p>
  if (error) return <Problem error={error} />
  if (!info) return <Loading />
  return (
    <section className="card pass-offer" aria-label="Event pass">
      <h2>{waiting} more {waiting === 1 ? 'person is' : 'people are'} ready to confirm</h2>
      <p>This event has reached the free limit of confirmed payments. An event pass costs {rupees(info.pricePaise)} once, and removes the limit for this event. Registration stays open either way.</p>
      <PayBox upiId={info.upiId} payeeName={info.payeeName} paise={info.pricePaise} note={info.note} />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => {
            await api(`/my/events/${event.id}/pass`, 'POST', { ref })
            await onDone()
          })
        }}
      >
        <Field label="12-digit UPI number of your payment" inputMode="numeric" className="number" required maxLength={40} value={ref} onChange={(e) => setRef(e.target.value)} />
        <ErrorText>{failed}</ErrorText>
        <button className="button primary" disabled={busy}>Unlock this event</button>
      </form>
    </section>
  )
}
