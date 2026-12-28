import { useState } from 'react'
import { Link } from 'react-router'
import { longDate } from '../../../shared/dates.ts'
import { rupees } from '../../../shared/engine/money.ts'
import type { Closed, EventSummary } from '../../../shared/types.ts'
import { api } from '../api.ts'
import { Chip, ErrorText, Loading, Problem, Shell, useAction, useApp, useLoad, useTitle } from '../ui.tsx'

export const StatusChip = ({ closed, blocked }: { closed: Closed; blocked: boolean }) =>
  blocked ? <Chip tone="bad">Taken down</Chip> : closed === null ? <Chip tone="good">Open</Chip> : closed === 'draft' ? <Chip tone="warn">Draft</Chip> : <Chip tone="plain">{closed === 'over' ? 'Over' : 'Closed'}</Chip>

export function VerifyNotice() {
  const { info } = useApp()
  const { busy, error, run } = useAction()
  const [sent, setSent] = useState(false)
  if (!info.me || info.me.verified) return null
  return (
    <div className="notice">
      <p>We sent a link to {info.me.email}. Confirm your email to publish events.</p>
      {sent ? <p role="status">Sent again. Check the spam folder too.</p> : <button type="button" className="link" disabled={busy} onClick={() => run(async () => (await api('/auth/verify/resend', 'POST'), setSent(true)))}>Send it again</button>}
      <p>Wrong address? <Link to="/app/account">Correct it</Link>.</p>
      <ErrorText>{error}</ErrorText>
    </div>
  )
}

export function Events() {
  const { data, error, reload } = useLoad<EventSummary[]>('/my/events')
  useTitle('My events')
  return (
    <Shell>
      <VerifyNotice />
      {error && !data ? (
        <Problem error={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : data.length === 0 ? (
        <div className="empty">
          <h1>Set up your first event</h1>
          <p>Name, date, price and your UPI ID. It takes about three minutes, and you can change everything later.</p>
          <div className="actions">
            <Link className="button primary" to="/app/new">Create an event</Link>
            <Link className="button" to="/check">Check a Google Form instead</Link>
          </div>
        </div>
      ) : (
        <>
          <div className="title-row">
            <h1>My events</h1>
            <Link className="button primary" to="/app/new">Create an event</Link>
          </div>
          <ul className="event-list">
            {data.map((event) => (
              <li key={event.id}>
                <Link to={`/app/events/${event.id}`}>
                  <strong>{event.title}</strong>
                  <span className="quiet">{longDate(event.startsAt)}</span>
                </Link>
                <StatusChip closed={event.closed} blocked={event.blocked} />
                <span>{event.confirmed} confirmed{event.collectedPaise > 0 && `, ${rupees(event.collectedPaise)}`}</span>
                {event.toCheck > 0 ? <Link className="button small primary" to={`/app/events/${event.id}/check`}>Check {event.toCheck}</Link> : <span />}
              </li>
            ))}
          </ul>
        </>
      )}
    </Shell>
  )
}
