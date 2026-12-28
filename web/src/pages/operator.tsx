import { useMemo, useState } from 'react'
import { indiaDay, longDateTime, shortDate } from '../../../shared/dates.ts'
import { match } from '../../../shared/engine/match.ts'
import { rupees } from '../../../shared/engine/money.ts'
import { groupDigits } from '../../../shared/engine/refs.ts'
import type { Statement } from '../../../shared/engine/statement.ts'
import type { OperatorPurchase, OperatorReport } from '../../../shared/types.ts'
import { api } from '../api.ts'
import { Results, StatementInput } from '../check.tsx'
import { Chip, ErrorText, Loading, Problem, Shell, SureButton, useAction, useLoad, useTitle } from '../ui.tsx'

export function Operator() {
  const { data, error, reload } = useLoad<{ purchases: OperatorPurchase[]; reports: OperatorReport[]; address: string }>('/operator')
  const [statement, setStatement] = useState<Statement | null>(null)
  const { busy, error: failed, run } = useAction()
  const today = indiaDay()
  useTitle('Operator')
  const claims = useMemo(
    () => (data?.purchases ?? []).filter((p) => p.state !== 'rejected').map((p) => ({ id: String(p.id), name: p.organiser, due: p.amountPaise, refs: [p.ref], settled: p.state === 'verified', on: indiaDay(p.createdAt) })),
    [data],
  )
  const outcome = useMemo(() => {
    if (!statement) return null
    const found = match(claims, statement, [], today)
    return { ...found, manyNames: false, results: found.results.map((result) => ({ ...result, otherName: false })) }
  }, [claims, statement, today])
  if (error && !data) return <Shell><Problem error={error} retry={reload} /></Shell>
  if (!data) return <Shell><Loading /></Shell>
  const decide = (ids: string[], state: 'verified' | 'rejected') => run(async () => (await api('/operator/purchases', 'POST', { ids: ids.map(Number), state }), await reload()))
  const block = (what: string, blocked: boolean) => run(async () => (await api(`/operator/${what}/block`, 'POST', { blocked }), await reload()))
  const open = data.purchases.filter((p) => p.state === 'claimed')

  return (
    <Shell>
      <h1>Operator</h1>
      <ErrorText>{failed}</ErrorText>
      <section className="step">
        <h2>Event passes to verify: {open.length}</h2>
        {open.length > 0 && <StatementInput onChange={setStatement} />}
        {outcome && (
          <Results
            claims={claims}
            outcome={outcome}
            statement={statement!}
            prices={[]}
            groupAction={(verdict, list) => verdict === 'paid' && !statement!.unsure && <button type="button" className="button primary" disabled={busy} onClick={() => decide(list.map(({ claim }) => claim.id), 'verified')}>Verify {list.length}</button>}
          />
        )}
        <ul className="rows">
          {data.purchases.map((p) => (
            <li key={p.id}>
              <div className="who">
                <strong>{p.organiser}</strong>
                <span>{rupees(p.amountPaise)}</span>
                <Chip tone={p.state === 'verified' ? 'good' : p.state === 'rejected' ? 'bad' : 'wait'}>{p.state === 'claimed' ? 'To verify' : p.state === 'verified' ? 'Verified' : 'Refused'}</Chip>
              </div>
              <p>{[p.eventTitle, p.email].filter(Boolean).join(', ')}, <span className="number">{groupDigits(p.ref)}</span>, {shortDate(p.createdAt)}</p>
              {p.state !== 'verified' && (
                <div className="acts">
                  <button type="button" className="button small" disabled={busy} onClick={() => decide([String(p.id)], 'verified')}>Verify</button>
                  {p.state === 'claimed' && <SureButton className="button small" busy={busy} sure="Yes, the money did not arrive" onClick={() => decide([String(p.id)], 'rejected')}>Refuse</SureButton>}
                </div>
              )}
            </li>
          ))}
        </ul>
        {!data.purchases.length && <p className="quiet">No passes sold yet.</p>}
      </section>
      <section className="step">
        <h2>Reported pages: {data.reports.length}</h2>
        <ul className="rows">
          {data.reports.map((r) => (
            <li key={r.id}>
              <div className="who"><strong>{r.title}</strong>{!r.eventId ? <Chip tone="plain">Event deleted</Chip> : r.blocked && <Chip tone="bad">Taken down</Chip>}{r.accountBlocked && <Chip tone="bad">Organiser blocked</Chip>}</div>
              <p>{r.reason}{r.contact && ` (${r.contact})`}</p>
              <p className="quiet">{r.organiser}, {r.email}, {longDateTime(r.createdAt)}</p>
              {r.upiIds && <p className="quiet">UPI ID when it was reported: {r.upiIds}</p>}
              <div className="acts">
                {r.eventId && <a className="button small" href={`/e/${r.slug}`} target="_blank" rel="noreferrer">Open</a>}
                {r.eventId && !r.accountBlocked && <button type="button" className="button small" disabled={busy} onClick={() => block(`events/${r.eventId}`, !r.blocked)}>{r.blocked ? 'Put back online' : 'Take down'}</button>}
                {r.accountBlocked ? <button type="button" className="button small" disabled={busy} onClick={() => block(`reports/${r.id}`, false)}>Unblock the organiser</button> : <SureButton className="button small" busy={busy} sure="Yes, take down all their events" onClick={() => block(`reports/${r.id}`, true)}>Block the organiser</SureButton>}
                <button type="button" className="button small" disabled={busy} onClick={() => run(async () => (await api(`/operator/reports/${r.id}/close`, 'POST'), await reload()))}>Done</button>
              </div>
            </li>
          ))}
        </ul>
        {!data.reports.length && <p className="quiet">Nothing reported.</p>}
      </section>
      <section className="step">
        <h2>Server</h2>
        <p>The server sees you at {data.address}. If that is not the public address of your own connection, change TRUST_PROXY. Otherwise all visitors share the same limits.</p>
      </section>
    </Shell>
  )
}
