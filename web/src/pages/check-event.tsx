import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { indiaDay, shortDate } from '../../../shared/dates.ts'
import { doubtful, evidenceOf, match, type Result, type UsedElsewhere, type Verdict } from '../../../shared/engine/match.ts'
import { rupees } from '../../../shared/engine/money.ts'
import { groupDigits } from '../../../shared/engine/refs.ts'
import type { Statement } from '../../../shared/engine/statement.ts'
import type { ConfirmItem, ConfirmResult, OwnEvent, PassInfo, Problem as ProblemKind, Registration, RegistrationList } from '../../../shared/types.ts'
import { api, whatsApp } from '../api.ts'
import { Results, StatementInput, type PersonClaim } from '../check.tsx'
import { PayBox } from '../pay.tsx'
import { Chip, ErrorText, Field, Loading, Problem, Shell, SureButton, useAction, useApp, useLoad, useTitle } from '../ui.tsx'
import { question, reminder } from './manage.tsx'

interface EventClaim extends PersonClaim {
  person: Registration
}

const toClaim = (person: Registration, earlier: EventClaim['earlier']): EventClaim => ({
  id: String(person.id), name: person.name, payer: person.payerName, due: person.amountPaise, person, settled: person.state === 'confirmed', codes: [person.code],
  refs: person.state === 'confirmed' && person.confirmedRefs.length ? person.confirmedRefs : person.refs,
  on: person.claimedAt ? indiaDay(person.claimedAt) : null, since: indiaDay(person.createdAt),
  earlier,
})

const MONEY_CAME: Verdict[] = ['short', 'reused']

const people = (n: number) => (n === 1 ? '1 person' : `${n} people`)

const MOST = 1000
const inParts = <T,>(all: T[]) => Array.from({ length: Math.ceil(all.length / MOST) }, (_, i) => all.slice(i * MOST, (i + 1) * MOST))

const someNames = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '))

type Picked = { claim: EventClaim; result: Result }

interface News {
  good: string
  bad: string[]
}

function newsOf(result: ConfirmResult, names: Map<number, string>, mail: boolean): News {
  const n = result.confirmed.length
  const tickets = !mail || !result.mailed ? 'Their tickets are on their pages now.' : result.mailed === n ? 'Their tickets are on the way by email.' : `${result.mailed} of them ${result.mailed === 1 ? 'gets' : 'get'} an email. The others find their ticket on their page.`
  const who = (ids: number[]) => someNames(ids.map((id) => names.get(id) ?? 'Someone'))
  const where = [...new Set(result.taken.flatMap((one) => one.where))]
  const full = [...new Set(result.full.map((one) => one.ticket))]
  return {
    good: n ? `${people(n)} confirmed. ${tickets}` : '',
    bad: [
      result.taken.length ? `Not confirmed: ${who(result.taken.map((one) => one.id))}. ${where.length ? `The payment was already used for ${someNames(where)}.` : 'The money does not cover them all.'} Look at them below. If it is right all the same, choose “Confirm anyway”.` : '',
      result.full.length ? `Not confirmed: ${who(result.full.map((one) => one.id))}. No seats are left for ${full.join(' and ')}. Raise the seats under Edit, or return the money.` : '',
    ].filter(Boolean),
  }
}

const spentByCancelled = (people: Registration[]): UsedElsewhere[] =>
  people
    .filter((person) => person.state === 'cancelled' && person.confirmedAt !== null && person.amountPaise > 0)
    .flatMap((person) => (person.confirmedRefs.length ? person.confirmedRefs : person.refs).map((ref) => ({ id: person.id, ref, paise: person.amountPaise, where: `${person.name}, whose registration was cancelled` })))

const ASKABLE: Partial<Record<Verdict, ProblemKind>> = { missing: 'missing', short: 'short', reused: 'reused', noref: 'noref' }

export function CheckEvent() {
  const { id = '' } = useParams()
  const today = indiaDay()
  const { info } = useApp()
  const event = useLoad<OwnEvent>(`/my/events/${id}`)
  const list = useLoad<RegistrationList>(`/my/events/${id}/registrations`)
  const [statement, setStatement] = useState<Statement | null>(null)
  const [news, setNews] = useState<News>({ good: '', bad: [] })
  const [waiting, setWaiting] = useState(0)
  const [refused, setRefused] = useState<number[]>([])
  const [bothAccounts, setBothAccounts] = useState(false)
  const { busy, error, run } = useAction()
  const saved = useRef<Statement | null>(null)
  const newsBox = useRef<HTMLDivElement>(null)
  useTitle(event.data ? `Check payments, ${event.data.title}` : 'Check payments')

  const claims = useMemo(() => {
    const earlier = bothAccounts ? [] : (event.data?.earlierUpi ?? []).map(({ upiId, until }) => ({ account: upiId === event.data!.upiId ? '' : upiId, until }))
    return (list.data?.registrations ?? []).filter((r) => r.state !== 'cancelled' && r.amountPaise > 0).map((r) => toClaim(r, earlier))
  }, [list.data, event.data, bothAccounts])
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
    if (news.good || news.bad.length) newsBox.current?.scrollIntoView({ block: 'center' })
  }, [news])

  if (event.error && !event.data) return <Shell><Problem error={event.error} retry={event.reload} /></Shell>
  if (list.error && !list.data) return <Shell><Problem error={list.error} retry={list.reload} /></Shell>
  if (!event.data || !list.data) return <Shell><Loading /></Shell>
  const own = event.data
  const open = claims.filter((claim) => !claim.settled)
  const claimed = open.filter((claim) => claim.person.state !== 'unpaid').length
  const oneByOne = statement?.unsure ?? false
  const before = own.earlierUpi.filter((one) => one.upiId !== own.upiId).at(-1)
  const limited = info.freePaid !== null && own.pass === 'none' && (waiting > 0 || (claimed > 0 && own.paidConfirmed >= info.freePaid))

  const toItem = (claim: EventClaim, result: Result): ConfirmItem => {
    const rows = result.rows.map((row) => statement!.rows[row]!).filter((row) => row.side !== 'debit')
    return {
      id: claim.person.id, payments: rows.slice(0, 20).map((row) => ({ refs: evidenceOf(row).slice(0, 20), paise: row.paise })),
      paidPaise: result.sharedWith.length || result.verdict === 'reused' ? result.due : result.paid || null, paidOn: rows.at(-1)?.date ?? null,
    }
  }

  const send = (body: { how: 'statement' | 'manual'; force: boolean; items: ConfirmItem[] }) =>
    run(async () => {
      const all: ConfirmResult = { confirmed: [], waiting: 0, taken: [], full: [], mailed: 0 }
      try {
        for (const items of inParts(body.items)) {
          const part = await api<ConfirmResult>(`/my/events/${id}/confirm`, 'POST', { ...body, items })
          all.confirmed.push(...part.confirmed)
          all.taken.push(...part.taken)
          all.full.push(...part.full)
          all.waiting += part.waiting
          all.mailed += part.mailed
        }
      } finally {
        setNews(newsOf(all, new Map(claims.map((claim) => [claim.person.id, claim.name])), info.mail))
        setWaiting(all.waiting)
        setRefused((old) => [...old, ...all.taken.map((one) => one.id)])
        await Promise.all([list.reload(), event.reload()])
      }
    })
  const confirm = (picked: Picked[], force = false) => send({ how: 'statement', force, items: picked.map(({ claim, result }) => toItem(claim, result)) })
  const confirmUnread = (claim: EventClaim) =>
    send({
      how: 'manual', force: refused.includes(claim.person.id),
      items: [{ id: claim.person.id, payments: [{ refs: claim.refs.filter((ref) => statement!.unreadRefs?.includes(ref)), paise: claim.due }], paidPaise: null, paidOn: null }],
    })

  const ask = (verdict: Verdict, picked: Picked[]) =>
    run(async () => {
      const problem = ASKABLE[verdict]!
      let [n, mailed] = [0, 0]
      for (const part of inParts(picked)) {
        const answer = await api<{ changed: number[]; mailed: number }>(`/my/events/${id}/problems`, 'POST', {
          items: part.map(({ claim, result }) => ({ id: claim.person.id, problem, paidPaise: verdict === 'short' ? result.paid : null })),
        })
        n += answer.changed.length
        mailed += answer.mailed
      }
      const how = !mailed ? '. You can also send them a WhatsApp message' : mailed === n ? `, and ${n === 1 ? 'gets' : 'get'} an email` : `. ${mailed} of them get an email`
      setNews({ good: `${n} ${n === 1 ? 'person sees' : 'people see'} on their page what to correct${how}.`, bad: [] })
      await list.reload()
    })

  const cancel = (picked: Picked[]) =>
    run(async () => {
      let n = 0
      for (const part of inParts(picked)) n += (await api<{ changed: number[] }>(`/my/events/${id}/change`, 'POST', { action: 'cancel-silent', ids: part.map(({ claim }) => claim.person.id) })).changed.length
      const stay = picked.length - n
      setNews({
        good: n ? `${people(n)} cancelled. You can restore them on the event page.` : '',
        bad: stay ? [`${people(stay)} answered in the meantime and ${stay === 1 ? 'was' : 'were'} not cancelled. Look at the list again.`] : [],
      })
      await Promise.all([list.reload(), event.reload()])
    })

  const bought = (after: OwnEvent) => {
    event.setData(after)
    setWaiting(0)
    setNews({ good: after.pass === 'waiting' ? '' : 'The free limit is gone for this event. You can confirm the rest now.', bad: [] })
  }

  const asked = (claim: EventClaim, verdict: Verdict) => claim.person.state === 'problem' && claim.person.problem === ASKABLE[verdict]
  const silent = (claim: EventClaim, verdict: Verdict) => asked(claim, verdict) && Date.now() - Date.parse(claim.person.problemAt!) > 24 * 3600_000
  const against = ({ claim, result }: Picked) =>
    refused.includes(claim.person.id) || (result.verdict === 'reused' && (result.left < result.due || (result.owner !== null && result.owner !== claim.id)))

  return (
    <Shell>
      <p><Link to={`/app/events/${id}`}>{own.title}</Link></p>
      <h1>Check payments</h1>
      <p className="lead">
        {claimed ? `${claimed} ${claimed === 1 ? 'person says' : 'people say'} they paid.` : 'Nobody is waiting for a check right now.'} Add the statement of {own.upiId || 'your account'} to see whose money arrived.
        {before && ` Payments up to ${shortDate(before.until)} went to ${before.upiId}, so add the statement of that account too.`}
        {own.lastCheck?.coveredTo && ` Your last one went up to ${shortDate(own.lastCheck.coveredTo)}.`}
      </p>
      <StatementInput
        onChange={(next) => {
          setStatement(next)
          setNews({ good: '', bad: [] })
        }}
      />
      {before && statement && (
        <label className="check">
          <input type="checkbox" checked={bothAccounts} onChange={(e) => setBothAccounts(e.target.checked)} />
          <span>I added the statement of {before.upiId} too</span>
        </label>
      )}
      <div ref={newsBox} className="news">
        <p className="live" role="status">{news.good}</p>
        {news.bad.map((text) => <p key={text} className="notice bad" role="alert">{text}</p>)}
      </div>
      {own.pass === 'waiting' && <p className="notice">Your payment for the event pass is being checked. You can confirm more people once it is verified.</p>}
      {own.refusedPass && (
        <p className="notice bad">
          Your payment {groupDigits(own.refusedPass)} for the event pass was not found.{info.operatorEmail ? ` If the number is right, write to ${info.operatorEmail}.` : ''} If it had a typo, enter the right number when you confirm more people.
        </p>
      )}
      {limited && <Pass event={own} waiting={waiting} onDone={bought} />}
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
            if (verdict === 'paid' && oneByOne) return null
            if (verdict === 'paid') {
              const ready = all.filter((one) => !against(one))
              const fitting = ready.filter(({ result }) => !doubtful(result))
              const mixed = fitting.length > 0 && fitting.length < ready.length
              if (!ready.length) return null
              return (
                <div className="actions">
                  {mixed && <button type="button" className="button primary" disabled={busy} onClick={() => confirm(fitting)}>Confirm {fitting.length}, leave {ready.length - fitting.length}</button>}
                  <button type="button" className={mixed ? 'button' : 'button primary'} disabled={busy} onClick={() => confirm(ready)}>Confirm {ready.length === 1 ? 'this person' : `all ${ready.length}`}</button>
                </div>
              )
            }
            if (!ASKABLE[verdict]) return null
            const rest = all.filter(({ claim, result }) => !asked(claim, verdict) && result.owner !== claim.id)
            const [n, whom] = [rest.length, rest.length < all.length ? 'the other' : rest.length === 1 ? 'them' : 'all']
            const quiet = MONEY_CAME.includes(verdict) ? [] : all.filter(({ claim }) => silent(claim, verdict))
            const owners = oneByOne || verdict !== 'reused' ? [] : all.filter((one) => one.result.owner === one.claim.id && !against(one))
            return (
              <div className="actions">
                {owners.length > 1 && <button type="button" className="button" disabled={busy} onClick={() => confirm(owners)}>Confirm the {owners.length} whose name fits</button>}
                {rest.length > 0 && <button type="button" className="button" disabled={busy} onClick={() => ask(verdict, rest)}>Ask {whom}{whom === 'them' ? '' : n === 1 ? ' one' : ` ${n}`} to fix it</button>}
                {quiet.length > 0 && <SureButton busy={busy} sure={`Yes, cancel ${people(quiet.length)}`} onClick={() => cancel(quiet)}>Cancel {quiet.length} who did not answer</SureButton>}
              </div>
            )
          }}
          rowAction={(verdict, claim, result) => verdict === 'paid' ? (doubtful(result) || oneByOne || against({ claim, result })) && (
            <>
              <button type="button" className="button small" disabled={busy} onClick={() => confirm([{ claim, result }], against({ claim, result }))}>{against({ claim, result }) ? 'Confirm anyway' : 'Confirm'}</button>
              {doubtful(result) && <a className="button small" href={whatsApp(claim.person.phone, question(own, claim.person, result.otherName ? null : statement!.rows[result.rows[0]!]!.date))} target="_blank" rel="noreferrer">WhatsApp</a>}
            </>
          ) : (
            <>
              {(verdict === 'likely' || verdict === 'reused') && <button type="button" className="button small" disabled={busy} onClick={() => confirm([{ claim, result }], against({ claim, result }))}>{against({ claim, result }) ? 'Confirm anyway' : verdict === 'likely' ? 'Yes, confirm' : 'Confirm this one'}</button>}
              {verdict === 'unread' && <SureButton className="button small" busy={busy} sure={`Yes, I got ${rupees(claim.due)}`} onClick={() => confirmUnread(claim)}>{refused.includes(claim.person.id) ? 'Confirm anyway' : 'Confirm by hand'}</SureButton>}
              {!['outside', 'unread'].includes(verdict) && result.owner !== claim.id && result.suggestion?.why !== 'side' && <a className="button small" href={whatsApp(claim.person.phone, reminder(own, { ...claim.person, paidPaise: result.paid }, 'problem', ASKABLE[verdict] ?? 'missing'))} target="_blank" rel="noreferrer">WhatsApp</a>}
              {asked(claim, verdict) && <Chip tone="plain">{silent(claim, verdict) ? `Asked on ${shortDate(claim.person.problemAt!)}` : 'Already asked'}</Chip>}
            </>
          )}
        />
      )}
    </Shell>
  )
}

function Pass({ event, waiting, onDone }: { event: OwnEvent; waiting: number; onDone: (after: OwnEvent) => void }) {
  const { data: info, error } = useLoad<PassInfo>(`/my/events/${event.id}/pass`)
  const { busy, error: failed, run } = useAction()
  const [ref, setRef] = useState('')
  if (error) return <Problem error={error} />
  if (!info) return <Loading />
  return (
    <section className="card pass-offer" aria-label="Event pass">
      <h2>{waiting ? `${waiting} more ${waiting === 1 ? 'person is' : 'people are'} ready to confirm` : 'The free limit is reached'}</h2>
      <p>This event has {event.paidConfirmed} confirmed payments, as many as are free. An event pass costs {rupees(info.pricePaise)} once, and removes the limit for this event. Registration stays open either way.</p>
      <PayBox upiId={info.upiId} payeeName={info.payeeName} paise={info.pricePaise} note={info.note} />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => onDone(await api<OwnEvent>(`/my/events/${event.id}/pass`, 'POST', { ref })))
        }}
      >
        <Field label="12-digit UPI number of your payment" inputMode="numeric" className="number" required maxLength={40} value={ref} onChange={(e) => setRef(e.target.value)} />
        <ErrorText>{failed}</ErrorText>
        <button className="button primary" disabled={busy}>Unlock this event</button>
      </form>
    </section>
  )
}
