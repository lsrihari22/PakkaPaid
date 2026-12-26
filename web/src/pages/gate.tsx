import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { timeOf } from '../../../shared/dates.ts'
import type { GateEvent, GatePerson, GateScan } from '../../../shared/types.ts'
import { api, ApiError, errorText, newKey } from '../api.ts'
import { Scanner } from '../scanner.tsx'
import { Loading, Problem, useLoad, useTitle } from '../ui.tsx'

type Shown = { tone: 'good' | 'warn' | 'bad'; title: string; text: string; person: GatePerson | null; undo?: number }

function present(scan: GateScan): Shown {
  const { person } = scan
  switch (scan.result) {
    case 'in':
      return { tone: 'good', title: 'Come in', text: person!.ticket, person, undo: 1 }
    case 'group':
      return { tone: 'good', title: `Group of ${person!.quantity}`, text: person!.entered ? `${person!.entered} already inside. How many now?` : 'How many are entering now?', person }
    case 'already':
      return { tone: 'bad', title: 'Already used', text: person!.enteredAt ? `Entered at ${timeOf(person!.enteredAt)}` : 'Everyone on this ticket is inside', person }
    case 'unpaid':
      return { tone: 'bad', title: 'Not paid', text: 'The payment is not confirmed. Send them to the organiser.', person }
    case 'cancelled':
      return { tone: 'bad', title: 'Cancelled', text: 'This registration was cancelled.', person }
    case 'other-event':
      return { tone: 'bad', title: 'Other event', text: 'This ticket is for a different event.', person: null }
    default:
      return { tone: 'bad', title: 'Not a ticket', text: 'This QR code is not from this event.', person: null }
  }
}

export function Gate() {
  const { token = '' } = useParams()
  const { data: event, error, reload } = useLoad<GateEvent>(`/gate/${token}`)
  const [shown, setShown] = useState<Shown | null>(null)
  const [query, setQuery] = useState('')
  const [people, setPeople] = useState<GatePerson[] | null>(null)
  const busy = useRef(false)
  const last = useRef({ code: '', at: 0 })
  const unanswered = useRef(new Map<string, string>())
  const [again, setAgain] = useState(0)
  useTitle(event ? `Gate, ${event.title}` : 'Gate')

  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === 'visible' && void reload(), 15_000)
    return () => clearInterval(timer)
  }, [reload])

  const tell = useCallback((next: Shown) => {
    setShown(next)
    navigator.vibrate?.(next.tone === 'good' ? 80 : [80, 60, 80])
  }, [])

  const dismiss = useCallback(() => {
    last.current.at = Date.now()
    setShown(null)
  }, [])

  useEffect(() => {
    if (!shown?.undo) return
    const timer = setTimeout(dismiss, 2600)
    return () => clearTimeout(timer)
  }, [shown, dismiss])

  useEffect(() => {
    if (!again) return
    const timer = setTimeout(() => setAgain(0), 1500)
    return () => clearTimeout(timer)
  }, [again])

  const attempt = async (path: string, body: { code: string } | { id: number; count: number }, work: (send: <T>() => Promise<T>) => Promise<Shown | null>) => {
    if (busy.current) return
    busy.current = true
    const action = `${path} ${JSON.stringify(body)}`
    const key = unanswered.current.get(action) ?? newKey()
    unanswered.current.set(action, key)
    try {
      const next = await work((<T,>() => api<T>(`/gate/${token}/${path}`, 'POST', { ...body, attempt: key })))
      unanswered.current.delete(action)
      if (next) tell(next)
      else setShown(null)
      void reload()
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) unanswered.current.delete(action)
      last.current = { code: '', at: 0 }
      tell({ tone: 'bad', title: 'Try again', text: errorText(e), person: null })
    } finally {
      busy.current = false
    }
  }

  const onCode = (code: string) => {
    const now = Date.now()
    if (code === last.current.code && now - last.current.at < 5000) {
      last.current.at = now
      return setAgain(now)
    }
    last.current = { code, at: now }
    setAgain(0)
    void attempt('scan', { code }, async (send) => present(await send<GateScan>()))
  }

  const enter = (person: GatePerson, count: number) =>
    attempt('enter', { id: person.id, count }, async (send) => {
      const after = await send<GatePerson>()
      setPeople((list) => list?.map((one) => (one.id === after.id ? after : one)) ?? null)
      return { tone: 'good', title: 'Come in', text: count > 1 ? `${count} people, ${after.ticket}` : after.ticket, person: after, undo: count }
    })

  const undo = (person: GatePerson, count: number) =>
    attempt('undo', { id: person.id, count }, async (send) => {
      const after = await send<GatePerson>()
      setPeople((list) => list?.map((one) => (one.id === after.id ? after : one)) ?? null)
      last.current = { code: '', at: 0 }
      return null
    })

  useEffect(() => {
    if (query.trim().length < 2) return setPeople(null)
    let stale = false
    const timer = setTimeout(async () => {
      const found = await api<GatePerson[]>(`/gate/${token}/people?q=${encodeURIComponent(query)}`).catch(() => null)
      if (!stale) setPeople(found)
    }, 250)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query, token])

  if (error && !event) return <main className="page"><Problem error={error} retry={reload} /></main>
  if (!event) return <Loading />
  return (
    <main className="gate">
      <header>
        <h1>{event.title}</h1>
        <p aria-live="polite"><strong>{event.entered}</strong> of {event.expected} inside</p>
      </header>
      <div className="gate-view">
        <Scanner paused={shown !== null} onCode={onCode} />
        <p className="gate-again" role="status">{again > 0 && !shown && 'This ticket was just scanned.'}</p>
        {shown && (
          <div className={`gate-result ${shown.tone}`} role="alert">
            <h2>{shown.title}</h2>
            {shown.person && <p className="gate-name">{shown.person.name}</p>}
            <p>{shown.text}</p>
            {shown.person && shown.title.startsWith('Group') && (
              <div className="counts">
                {Array.from({ length: shown.person.quantity - shown.person.entered }, (_, i) => i + 1).map((count) => (
                  <button key={count} type="button" onClick={() => enter(shown.person!, count)}>{count}</button>
                ))}
              </div>
            )}
            <div className="gate-acts">
              {shown.undo && shown.person && <button type="button" onClick={() => undo(shown.person!, shown.undo!)}>Undo</button>}
              <button type="button" onClick={dismiss}>{shown.tone === 'good' && shown.undo ? 'Next' : 'Scan the next one'}</button>
            </div>
          </div>
        )}
      </div>
      <section className="gate-search">
        <label htmlFor="search">No QR code? Search by name, last 4 digits of the phone, or code</label>
        <input id="search" type="search" autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} />
        {people && (
          <ul>
            {people.map((person) => (
              <li key={person.id}>
                <div>
                  <strong>{person.name}</strong>
                  <span>{person.ticket}, {person.code}{person.quantity > 1 && `, ${person.entered} of ${person.quantity} inside`}</span>
                </div>
                {person.state !== 'confirmed' ? (
                  <span className="chip bad">Not paid</span>
                ) : person.entered >= person.quantity ? (
                  <span className="chip plain">Inside{person.enteredAt && ` since ${timeOf(person.enteredAt)}`}</span>
                ) : (
                  <button type="button" className="button small primary" onClick={() => enter(person, 1)}>Let in{person.quantity > 1 && ' 1'}</button>
                )}
              </li>
            ))}
            {!people.length && <li className="quiet">Nobody found.</li>}
          </ul>
        )}
      </section>
    </main>
  )
}
