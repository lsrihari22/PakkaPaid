import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api } from '../api.ts'
import { ErrorText, Field, Shell, useAction, useApp, useTitle } from '../ui.tsx'

const Frame = ({ title, children }: { title: string; children: ReactNode }) => {
  useTitle(title)
  return (
    <Shell>
      <div className="narrow">
        <h1>{title}</h1>
        {children}
      </div>
    </Shell>
  )
}

export function Login() {
  const { refresh, info } = useApp()
  const { busy, error, run } = useAction()
  const [form, setForm] = useState({ email: '', password: '' })
  return (
    <Frame title="Log in">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => {
            await api('/auth/login', 'POST', form)
            await refresh()
          })
        }}
      >
        <Field label="Email" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <Field label="Password" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <ErrorText>{error}</ErrorText>
        <button className="button primary block" disabled={busy}>Log in</button>
      </form>
      <p>New here? <Link to="/signup">Create an account</Link>.{info.mail && <> Forgot the password? <Link to="/forgot">Set a new one</Link>.</>}</p>
    </Frame>
  )
}

export function Signup() {
  const { refresh } = useApp()
  const { busy, error, field, run } = useAction()
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value })
  const of = (name: string) => (field === name ? error : '')
  return (
    <Frame title="Create your account">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => {
            await api('/auth/signup', 'POST', form)
            await refresh()
          })
        }}
      >
        <Field label="Club or organiser name" hint="People see this on your event page." autoComplete="organization" required maxLength={80} value={form.name} onChange={set('name')} error={of('name')} />
        <Field label="Email" type="email" autoComplete="email" required value={form.email} onChange={set('email')} error={of('email')} />
        <Field label="Password" type="password" autoComplete="new-password" hint="At least 10 characters." required minLength={10} value={form.password} onChange={set('password')} error={of('password')} />
        {!['name', 'email', 'password'].includes(field) && <ErrorText>{error}</ErrorText>}
        <button className="button primary block" disabled={busy}>{busy ? 'One moment…' : 'Create account'}</button>
      </form>
      <p>Already have an account? <Link to="/login">Log in</Link>. By creating one you accept the <Link to="/terms">terms</Link>.</p>
    </Frame>
  )
}

export function Forgot() {
  const { busy, error, run } = useAction()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  return (
    <Frame title="Set a new password">
      {sent ? (
        <p role="status">If there is an account for {email}, a link is on its way. It works for 1 hour.</p>
      ) : (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              await api('/auth/forgot', 'POST', { email })
              setSent(true)
            })
          }}
        >
          <Field label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <ErrorText>{error}</ErrorText>
          <button className="button primary block" disabled={busy}>Send me a link</button>
        </form>
      )}
    </Frame>
  )
}

export function Reset() {
  const { token = '' } = useParams()
  const { refresh } = useApp()
  const navigate = useNavigate()
  const { busy, error, run } = useAction()
  const [password, setPassword] = useState('')
  return (
    <Frame title="Choose a new password">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => {
            await api('/auth/reset', 'POST', { token, password })
            await refresh()
            navigate('/app', { replace: true })
          })
        }}
      >
        <Field label="New password" type="password" autoComplete="new-password" hint="At least 10 characters." required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <button className="button primary block" disabled={busy}>Save and log in</button>
      </form>
    </Frame>
  )
}

export function Verify() {
  const { token = '' } = useParams()
  const { refresh, info } = useApp()
  const { error, run } = useAction()
  const [done, setDone] = useState(false)
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void run(async () => {
      await api('/auth/verify', 'POST', { token })
      setDone(true)
      await refresh()
    })
  }, [])
  return (
    <Frame title="Confirm your email">
      {done ? <p role="status">Your email is confirmed. You can publish events now.</p> : error ? <ErrorText>{error}</ErrorText> : <p role="status">One moment…</p>}
      {(done || error) && <Link className="button primary" to={info.me ? '/app' : '/login'}>{info.me ? 'Go to my events' : 'Log in'}</Link>}
    </Frame>
  )
}

function CorrectEmail({ email }: { email: string }) {
  const { refresh } = useApp()
  const { busy, error, run } = useAction()
  const [form, setForm] = useState({ email, password: '' })
  const [sent, setSent] = useState('')
  return (
    <form
      className="card"
      aria-label="Correct your email"
      onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          await api('/auth/email', 'PUT', form)
          await refresh()
          setSent(form.email)
          setForm({ ...form, password: '' })
        })
      }}
    >
      <p>This email is not confirmed yet. If it has a typo, correct it here.</p>
      <Field label="Correct email" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
      <Field label="Password for this account" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
      <ErrorText>{error}</ErrorText>
      <button className="button" disabled={busy}>Change it and send a link</button>
      {sent && <p role="status">A new link is on its way to {sent}.</p>}
    </form>
  )
}

export function Account() {
  const { info, refresh } = useApp()
  const navigate = useNavigate()
  const me = info.me!
  const save = useAction()
  const remove = useAction()
  const [form, setForm] = useState({ name: me.name, password: '', newPassword: '' })
  const [saved, setSaved] = useState(false)
  const [password, setPassword] = useState('')
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setSaved(false)
    setForm({ ...form, [key]: e.target.value })
  }
  return (
    <Frame title="Account">
      <p>{me.email}</p>
      {!me.verified && <CorrectEmail email={me.email} />}
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          void save.run(async () => {
            await api('/auth/account', 'PUT', form)
            await refresh()
            setForm({ ...form, password: '', newPassword: '' })
            setSaved(true)
          })
        }}
      >
        <Field label="Club or organiser name" required maxLength={80} value={form.name} onChange={set('name')} />
        <Field label="New password" optional type="password" autoComplete="new-password" minLength={10} value={form.newPassword} onChange={set('newPassword')} />
        {form.newPassword && <Field label="Current password" type="password" autoComplete="current-password" required value={form.password} onChange={set('password')} />}
        <ErrorText>{save.error}</ErrorText>
        <div className="actions">
          <button className="button primary" disabled={save.busy}>Save</button>
          {saved && <span role="status">Saved</span>}
        </div>
      </form>
      <button
        type="button"
        className="button"
        onClick={async () => {
          await api('/auth/logout', 'POST')
          await refresh()
          navigate('/')
        }}
      >
        Log out
      </button>
      <details className="danger">
        <summary>Delete my account</summary>
        <p>This deletes your events, all registrations and tickets. People will not be able to enter with their QR codes any more. It cannot be undone.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void remove.run(async () => {
              await api('/auth/account', 'DELETE', { password })
              await refresh()
              navigate('/')
            })
          }}
        >
          <Field label="Your password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <ErrorText>{remove.error}</ErrorText>
          <button className="button bad" disabled={remove.busy}>Delete everything</button>
        </form>
      </details>
    </Frame>
  )
}
