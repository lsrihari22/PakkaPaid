import { useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { longDate, longDateTime, timeOf } from '../../../shared/dates.ts'
import { rupees } from '../../../shared/engine/money.ts'
import type { PublicEvent } from '../../../shared/types.ts'
import { api, myRegistrations, newKey, rememberRegistration } from '../api.ts'
import { Dialog, ErrorText, Field, Loading, Problem, Select, Shell, TextArea, useAction, useApp, useLoad, useTitle } from '../ui.tsx'

export function EventPage() {
  const { slug = '' } = useParams()
  const { data: event, error, reload } = useLoad<PublicEvent>(`/events/${slug}`)
  const [dialog, setDialog] = useState<'' | 'find' | 'report'>('')
  const { info } = useApp()
  useTitle(event?.title ?? '')
  if (error && !event) return <Shell plain><Problem error={error} retry={reload} /></Shell>
  if (!event) return <Shell plain><Loading /></Shell>
  const mine = myRegistrations(slug)

  return (
    <Shell plain>
      {event.preview && <p className="notice">Only you can see this page. Publish the event to open registration.</p>}
      <article className="event">
        <div className="event-about">
          {event.poster && <img className="poster" src={event.poster} alt={`Poster for ${event.title}`} />}
          <h1>{event.title}</h1>
          <p className="when"><strong>{longDate(event.startsAt)}</strong>, {timeOf(event.startsAt)}{event.venue && <><br />{event.venue}</>}</p>
          <p className="quiet">By {event.organiser}{event.contact && `, ${event.contact}`}</p>
          {event.description && <p className="description">{event.description}</p>}
        </div>
        <div className="event-form">
          {mine.length > 0 && (
            <div className="notice">
              <p>You already registered on this device:</p>
              <ul>{mine.map((one) => <li key={one.token}><Link to={`/r/${one.token}`}>Open the page of {one.name}</Link></li>)}</ul>
            </div>
          )}
          {event.closed && event.closed !== 'draft' ? (
            <div className="notice"><p><strong>{event.closed === 'over' ? 'This event is over.' : 'Registration is closed.'}</strong></p></div>
          ) : (
            <Register event={event} reload={reload} />
          )}
          <p className="small-links">
            {info.mail && <button type="button" className="link" onClick={() => setDialog('find')}>I registered, but lost my page</button>}
            <button type="button" className="link" onClick={() => setDialog('report')}>Report this page</button>
          </p>
        </div>
      </article>
      {dialog === 'find' && <Find slug={slug} onClose={() => setDialog('')} />}
      {dialog === 'report' && <Report slug={slug} onClose={() => setDialog('')} />}
    </Shell>
  )
}

function Register({ event, reload }: { event: PublicEvent; reload: () => Promise<void> }) {
  const navigate = useNavigate()
  const { busy, error, field, setError, run } = useAction()
  const key = useRef(newKey())
  const open = event.tickets.filter((ticket) => ticket.left !== 0)
  const [ticketId, setTicketId] = useState(open[0]?.id ?? 0)
  const [quantity, setQuantity] = useState(1)
  const [person, setPerson] = useState({ name: '', email: '', phone: '' })
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const ticket = event.tickets.find((one) => one.id === ticketId)
  if (!ticket || !open.length) {
    return <div className="notice"><p><strong>Sold out.</strong>{event.tickets.some((one) => one.pricePaise) && ' Seats of people who do not pay become free again, so check back later.'}</p></div>
  }
  const gone = ticket.left === 0
  const most = Math.max(1, Math.min(10, ticket.left ?? 10))
  const count = Math.min(quantity, most)
  const total = ticket.pricePaise * count
  const set = (name: keyof typeof person) => (e: { target: { value: string } }) => setPerson({ ...person, [name]: e.target.value })

  const submit = () =>
    run(async () => {
      try {
        const { token } = await api<{ token: string }>(`/events/${event.slug}/registrations`, 'POST', { key: key.current, ticketId, quantity: count, ...person, answers })
        rememberRegistration(event.slug, token, person.name.trim())
        navigate(`/r/${token}`)
      } catch (e) {
        void reload()
        throw e
      }
    })

  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <h2>Register</h2>
      <fieldset className="choices">
        <legend>Ticket</legend>
        {event.tickets.map((one) => (
          <label key={one.id} className={one.left === 0 ? 'choice off' : 'choice'}>
            <input type="radio" name="ticket" checked={one.id === ticketId} disabled={one.left === 0} onChange={() => (setTicketId(one.id), setError(''))} />
            <span>
              {one.name}
              {one.left === 0 ? <small>Sold out</small> : one.left !== null && one.left <= 20 && <small>{one.left} left</small>}
            </span>
            <strong>{one.pricePaise ? rupees(one.pricePaise) : 'Free'}</strong>
          </label>
        ))}
      </fieldset>
      {most > 1 && (
        <Select label="For how many people?" value={count} onChange={(e) => setQuantity(Number(e.target.value))}>
          {Array.from({ length: most }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </Select>
      )}
      <Field label="Name" name="name" autoComplete="name" required minLength={2} maxLength={80} value={person.name} onChange={set('name')} />
      <Field label="WhatsApp number" name="phone" type="tel" autoComplete="tel" required maxLength={20} value={person.phone} onChange={set('phone')} error={field === 'phone' ? error : ''} />
      <Field label="Email" name="email" type="email" autoComplete="email" required maxLength={254} value={person.email} onChange={set('email')} error={field === 'email' ? error : ''} />
      {event.questions.map((question) => {
        const common = { label: question.label, required: question.required, optional: !question.required, value: answers[question.id] ?? '' }
        const change = (e: { target: { value: string } }) => setAnswers({ ...answers, [question.id]: e.target.value })
        return question.options.length ? (
          <Select key={question.id} {...common} onChange={change}>
            <option value="">Choose</option>
            {question.options.map((option) => <option key={option}>{option}</option>)}
          </Select>
        ) : (
          <Field key={question.id} {...common} maxLength={500} onChange={change} />
        )
      })}
      {!['phone', 'email'].includes(field) && <ErrorText>{error}</ErrorText>}
      <button className="button primary block" disabled={busy || event.preview || gone}>{busy ? 'One moment…' : gone ? `${ticket.name} is sold out` : total ? `Register, then pay ${rupees(total)}` : 'Get my free ticket'}</button>
      {gone && <p className="quiet">Choose another ticket above. What you typed stays.</p>}
      {total > 0 && !gone && <p className="quiet">You pay the organiser directly by UPI on the next page.</p>}
    </form>
  )
}

function Find({ slug, onClose }: { slug: string; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  return (
    <Dialog title="Get my page back" onClose={onClose}>
      {sent ? (
        <p role="status">If {email} was used to register, the link is on its way. Check the spam folder too.</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              await api(`/events/${slug}/find`, 'POST', { email })
              setSent(true)
            })
          }}
        >
          <Field label="Email you registered with" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <ErrorText>{error}</ErrorText>
          <button className="button primary" disabled={busy}>Send me the link</button>
        </form>
      )}
    </Dialog>
  )
}

function Report({ slug, onClose }: { slug: string; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const [reason, setReason] = useState('')
  const [contact, setContact] = useState('')
  const [sent, setSent] = useState(false)
  return (
    <Dialog title="Report this page" onClose={onClose}>
      {sent ? (
        <p role="status">Thank you. We will look at it. If you already lost money, call the cybercrime helpline 1930.</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              await api(`/events/${slug}/report`, 'POST', { reason, contact })
              setSent(true)
            })
          }}
        >
          <TextArea label="What is wrong?" required minLength={5} maxLength={1000} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          <Field label="How can we reach you?" optional maxLength={120} value={contact} onChange={(e) => setContact(e.target.value)} />
          <ErrorText>{error}</ErrorText>
          <button className="button primary" disabled={busy}>Send report</button>
        </form>
      )}
    </Dialog>
  )
}

export const eventLine = (event: { startsAt: string; venue: string }) => `${longDateTime(event.startsAt)}${event.venue ? `, ${event.venue}` : ''}`
