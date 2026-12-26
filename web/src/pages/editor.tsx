import { useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { fromLocalInput, toLocalInput } from '../../../shared/dates.ts'
import { parseAmount } from '../../../shared/engine/money.ts'
import type { OwnEvent } from '../../../shared/types.ts'
import { UPI_ID, upiLink } from '../../../shared/upi.ts'
import { api, ApiError, newKey } from '../api.ts'
import { Qr } from '../qr.tsx'
import { ErrorText, Field, Loading, Problem, Shell, TextArea, useAction, useLoad, useTitle } from '../ui.tsx'

interface TicketDraft {
  key: string
  id?: number
  name: string
  price: string
  seats: string
}
interface QuestionDraft {
  key: string
  id?: string
  label: string
  required: boolean
  options: string
}
interface Draft {
  title: string
  startsAt: string
  venue: string
  description: string
  closesAt: string
  payeeName: string
  upiId: string
  upiIsBusiness: boolean
  contact: string
  tickets: TicketDraft[]
  questions: QuestionDraft[]
}

const blank = (): Draft => ({
  title: '', startsAt: '', venue: '', description: '', closesAt: '', payeeName: '', upiId: '', upiIsBusiness: false, contact: '',
  tickets: [{ key: newKey(), name: 'Entry', price: '', seats: '' }], questions: [],
})

const fromEvent = (event: OwnEvent): Draft => ({
  title: event.title, startsAt: toLocalInput(event.startsAt), venue: event.venue, description: event.description, closesAt: event.closesAt ? toLocalInput(event.closesAt) : '',
  payeeName: event.payeeName, upiId: event.upiId, upiIsBusiness: event.upiIsBusiness, contact: event.contact,
  tickets: event.tickets.filter((t) => !t.archived).map((t) => ({ key: String(t.id), id: t.id, name: t.name, price: String(t.pricePaise / 100), seats: t.seats === null ? '' : String(t.seats) })),
  questions: event.questions.map((q) => ({ key: q.id, id: q.id, label: q.label, required: q.required, options: q.options.join(', ') })),
})

function toBody(draft: Draft, password: string) {
  return {
    title: draft.title, description: draft.description, venue: draft.venue, startsAt: fromLocalInput(draft.startsAt), closesAt: draft.closesAt ? fromLocalInput(draft.closesAt) : null,
    payeeName: draft.payeeName, upiId: draft.upiId.trim(), upiIsBusiness: draft.upiIsBusiness, contact: draft.contact,
    tickets: draft.tickets.map((t) => {
      const price = t.price.trim() === '' ? { paise: 0 } : parseAmount(t.price)
      if (!price) throw new Error(`The price of “${t.name || 'a ticket'}” is not a number.`)
      return { ...(t.id ? { id: t.id } : {}), name: t.name, pricePaise: price.paise, seats: t.seats ? Number(t.seats) : null }
    }),
    questions: draft.questions.map((q) => ({
      ...(q.id ? { id: q.id } : {}), label: q.label, required: q.required, options: [...new Set(q.options.split(/[,\n]/).map((o) => o.trim()).filter(Boolean))],
    })),
    ...(password ? { password } : {}),
  }
}

export function Editor() {
  const { id } = useParams()
  const { data: event, error, reload } = useLoad<OwnEvent>(id ? `/my/events/${id}` : null)
  useTitle(id ? 'Edit event' : 'New event')
  if (id && error && !event) return <Shell><Problem error={error} retry={reload} /></Shell>
  if (id && !event) return <Shell><Loading /></Shell>
  return <Form key={id ?? 'new'} event={event} />
}

function Form({ event }: { event: OwnEvent | null }) {
  const navigate = useNavigate()
  const { busy, error, field, run } = useAction()
  const [draft, setDraft] = useState<Draft>(() => (event ? fromEvent(event) : blank()))
  const [poster, setPoster] = useState<string | null>(event?.poster ?? null)
  const picture = useRef<Blob | null>(null)
  const key = useRef(newKey())
  const [password, setPassword] = useState('')
  const [askPassword, setAskPassword] = useState(false)
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((old) => ({ ...old, [key]: value }))
  const text = (key: 'title' | 'startsAt' | 'venue' | 'description' | 'closesAt' | 'payeeName' | 'upiId' | 'contact') => ({
    value: draft[key],
    onChange: (e: { target: { value: string } }) => set(key, e.target.value),
    error: field === key ? error : '',
  })
  const change = <T extends { key: string }>(list: T[], key: string, part: Partial<T>) => list.map((one) => (one.key === key ? { ...one, ...part } : one))
  const paid = draft.tickets.some((t) => (parseAmount(t.price)?.paise ?? 0) > 0)
  const upiOk = UPI_ID.test(draft.upiId.trim()) && draft.payeeName.trim() !== ''

  const save = () =>
    run(async () => {
      try {
        const body = toBody(draft, password)
        const eventId = event ? event.id : (await api<{ id: number }>('/my/events', 'POST', { ...body, key: key.current })).id
        if (event) await api(`/my/events/${eventId}`, 'PUT', body)
        let note = ''
        try {
          if (picture.current) await api(`/my/events/${eventId}/poster`, 'PUT', picture.current)
          else if (event?.poster && !poster) await api(`/my/events/${eventId}/poster`, 'DELETE')
        } catch (e) {
          if (event) throw e
          note = 'The event is saved, but the poster is not. Add it again under Edit.'
        }
        navigate(`/app/events/${eventId}`, { state: { note } })
      } catch (e) {
        if (e instanceof ApiError && e.data.needPassword) setAskPassword(true)
        throw e
      }
    })

  return (
    <Shell>
      <h1>{event ? 'Edit event' : 'New event'}</h1>
      <form
        className="editor"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <section className="step">
          <h2>The event</h2>
          <Field label="Name" required minLength={3} maxLength={100} placeholder="Robowars 2027" {...text('title')} />
          <div className="fields two">
            <Field label="Starts" type="datetime-local" required {...text('startsAt')} />
            <Field label="Place" optional maxLength={160} placeholder="Main auditorium" {...text('venue')} />
          </div>
          <TextArea label="What people should know" optional rows={5} maxLength={5000} {...text('description')} />
          <Poster url={poster} onPick={(blob, url) => ((picture.current = blob), setPoster(url))} />
        </section>

        <section className="step">
          <h2>Tickets</h2>
          {draft.tickets.map((ticket, i) => (
            <div key={ticket.key} className="ticket-row">
              <Field label="Ticket" required maxLength={60} value={ticket.name} onChange={(e) => set('tickets', change(draft.tickets, ticket.key, { name: e.target.value }))} />
              <Field label="Price in ₹" inputMode="decimal" placeholder="Free" value={ticket.price} onChange={(e) => set('tickets', change(draft.tickets, ticket.key, { price: e.target.value }))} />
              <Field label="Seats" type="number" min={1} max={100000} placeholder="No limit" value={ticket.seats} onChange={(e) => set('tickets', change(draft.tickets, ticket.key, { seats: e.target.value }))} />
              {draft.tickets.length > 1 && <button type="button" className="link" onClick={() => set('tickets', draft.tickets.filter((one) => one.key !== ticket.key))}>Remove<span className="hidden"> ticket {i + 1}</span></button>}
            </div>
          ))}
          {draft.tickets.length < 12 && <button type="button" className="button small" onClick={() => set('tickets', [...draft.tickets, { key: newKey(), name: '', price: '', seats: '' }])}>Add another ticket type</button>}
        </section>

        {paid && (
          <section className="step">
            <h2>Where the money goes</h2>
            <p>People pay straight into this UPI ID. Use the account whose statement you can download.</p>
            <div className="upi">
              <div>
                <Field label="UPI ID" required autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={320} placeholder="name@okbank" {...text('upiId')} />
                <Field label="Account name" required maxLength={80} hint="The name people see in their app when they pay." {...text('payeeName')} />
                <label className="check">
                  <input type="checkbox" checked={draft.upiIsBusiness} onChange={(e) => set('upiIsBusiness', e.target.checked)} />
                  <span>This is a business or institution UPI ID<small>Phones then get an “Open my UPI app” button. With personal IDs, apps often refuse that.</small></span>
                </label>
              </div>
              {upiOk && (
                <div className="upi-test">
                  <Qr text={upiLink({ upiId: draft.upiId.trim(), payeeName: draft.payeeName.trim(), paise: 0, note: '' })} label="QR code to test your UPI ID" />
                  <p>Scan this with your own UPI app. If the right name appears, the ID is correct. You do not need to pay.</p>
                </div>
              )}
            </div>
            {askPassword && <Field label="Your password" type="password" autoComplete="current-password" hint="Needed because the event is published. It protects the people who pay if someone else gets into your account." value={password} onChange={(e) => setPassword(e.target.value)} />}
          </section>
        )}

        <section className="step">
          <h2>More questions</h2>
          <p>Name, phone and email are always asked.</p>
          {draft.questions.map((question, i) => (
            <div key={question.key} className="question-row">
              <Field label="Question" required maxLength={120} value={question.label} onChange={(e) => set('questions', change(draft.questions, question.key, { label: e.target.value }))} />
              <Field label="Answers to choose from" optional placeholder="CSE, ECE, DSAI" value={question.options} onChange={(e) => set('questions', change(draft.questions, question.key, { options: e.target.value }))} hint="Separate with commas. Leave empty for a text answer." />
              <label className="check"><input type="checkbox" checked={question.required} onChange={(e) => set('questions', change(draft.questions, question.key, { required: e.target.checked }))} /><span>Must be answered</span></label>
              <button type="button" className="link" onClick={() => set('questions', draft.questions.filter((one) => one.key !== question.key))}>Remove<span className="hidden"> question {i + 1}</span></button>
            </div>
          ))}
          {draft.questions.length < 10 && <button type="button" className="button small" onClick={() => set('questions', [...draft.questions, { key: newKey(), label: '', required: true, options: '' }])}>Add a question</button>}
        </section>

        <section className="step">
          <h2>Details</h2>
          <div className="fields two">
            <Field label="Contact for questions" optional maxLength={80} placeholder="98765 43210" hint="Shown on the event page." {...text('contact')} />
            <Field label="Registration closes" optional type="datetime-local" hint="Leave empty to keep it open until the day after the event starts." {...text('closesAt')} />
          </div>
        </section>

        <ErrorText>{error}</ErrorText>
        <div className="actions">
          <button className="button primary" disabled={busy}>{busy ? 'Saving…' : event ? 'Save' : 'Save and preview'}</button>
          <Link className="button" to={event ? `/app/events/${event.id}` : '/app'}>Cancel</Link>
        </div>
      </form>
    </Shell>
  )
}

async function shrink(file: File) {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error('This picture could not be opened. Use a JPG or PNG.')
  })
  for (const [side, quality] of [[1200, 0.82], [1200, 0.65], [900, 0.6], [700, 0.5]] as const) {
    const scale = Math.min(1, side / Math.max(picture.width, picture.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(picture.width * scale)
    canvas.height = Math.round(picture.height * scale)
    const pen = canvas.getContext('2d')!
    pen.fillStyle = '#fff'
    pen.fillRect(0, 0, canvas.width, canvas.height)
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (blob && blob.size < 600_000) return blob
  }
  throw new Error('This picture is too detailed to shrink. Try another one.')
}

function Poster({ url, onPick }: { url: string | null; onPick: (blob: Blob | null, url: string | null) => void }) {
  const { busy, error, run } = useAction()
  return (
    <div className="field">
      <span className="label">Poster <span className="optional">(optional)</span></span>
      {url && <img className="poster small" src={url} alt="Your poster" />}
      <div className="actions">
        <label className="button small file">
          {busy ? 'One moment…' : url ? 'Change picture' : 'Choose a picture'}
          <input
            type="file"
            accept="image/*"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void run(async () => {
                const blob = await shrink(file)
                onPick(blob, URL.createObjectURL(blob))
              })
            }}
          />
        </label>
        {url && <button type="button" className="link" onClick={() => onPick(null, null)}>Remove</button>}
      </div>
      <small>Also shown when you share the link on WhatsApp.</small>
      <ErrorText>{error}</ErrorText>
    </div>
  )
}
