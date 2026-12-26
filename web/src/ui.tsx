import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { Link, NavLink } from 'react-router'
import type { AppInfo } from '../../shared/types.ts'
import { api, ApiError, errorText } from './api.ts'

export const AppContext = createContext<{ info: AppInfo; refresh: () => Promise<void> }>(null!)
export const useApp = () => useContext(AppContext)

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} | PakkaPaid` : 'PakkaPaid: know who really paid'
  }, [title])
}

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [field, setField] = useState('')
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    setField('')
    try {
      await work()
      return true
    } catch (e) {
      setError(errorText(e))
      setField(e instanceof ApiError ? (e.data.field ?? '') : '')
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, field, setError, run }
}

export function useLoad<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: ApiError | null }>({ path, data: null, error: null })
  const current = useRef(path)
  current.current = path
  const reload = useCallback(async () => {
    if (path === null) return
    try {
      const data = await api<T>(path)
      if (current.current === path) setState({ path, data, error: null })
    } catch (e) {
      const error = e instanceof ApiError ? e : new ApiError(0, errorText(e))
      if (current.current === path) setState((old) => ({ path, data: old.path === path ? old.data : null, error }))
    }
  }, [path])
  useEffect(() => void reload(), [reload])
  const fresh = state.path === path
  const setData = useCallback((data: T) => setState({ path, data, error: null }), [path])
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, reload, setData }
}

export const Logo = () => (
  <Link to="/" className="logo">
    <img src="/icon.svg" alt="" width="30" height="30" />
    PakkaPaid
  </Link>
)

export const ErrorText = ({ children }: { children: string }) => (children ? <p className="error" role="alert">{children}</p> : null)

export const Loading = () => <p className="loading" role="status">Loading…</p>

export function Problem({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <div className="empty">
      <h1>{error.status === 404 ? 'Not found' : error.status === 410 ? 'Taken down' : error.status === 401 ? 'Log in again' : 'This did not load'}</h1>
      <p role="alert">{error.message}</p>
      {error.status === 401 ? (
        <button type="button" className="button primary" onClick={() => location.reload()}>Log in</button>
      ) : (
        retry && ![404, 410].includes(error.status) && <button type="button" className="button" onClick={retry}>Try again</button>
      )}
    </div>
  )
}

interface Wrapped {
  label: string
  hint?: ReactNode
  error?: string
  optional?: boolean
}

function Frame({ id, label, hint, error, optional, children }: Wrapped & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {optional && <span className="optional"> (optional)</span>}
      </label>
      {children}
      {hint && <small id={`${id}h`}>{hint}</small>}
      {error && <small className="error" id={`${id}e`}>{error}</small>}
    </div>
  )
}

const described = (id: string, hint: ReactNode, error?: string) => [hint ? `${id}h` : '', error ? `${id}e` : ''].filter(Boolean).join(' ') || undefined

export function Field({ label, hint, error, optional, ...input }: Wrapped & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId()
  return (
    <Frame {...{ id, label, hint, error, optional }}>
      <input id={id} aria-describedby={described(id, hint, error)} aria-invalid={error ? true : undefined} {...input} />
    </Frame>
  )
}

export function TextArea({ label, hint, error, optional, ...input }: Wrapped & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId()
  return (
    <Frame {...{ id, label, hint, error, optional }}>
      <textarea id={id} aria-describedby={described(id, hint, error)} {...input} />
    </Frame>
  )
}

export function Select({ label, hint, error, optional, children, ...input }: Wrapped & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId()
  return (
    <Frame {...{ id, label, hint, error, optional }}>
      <select id={id} aria-describedby={described(id, hint, error)} {...input}>{children}</select>
    </Frame>
  )
}

export function CopyButton({ text, children, className = 'button small', label }: { text: string; children: string; className?: string; label?: string }) {
  const [state, setState] = useState<'' | 'done' | 'failed'>('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setState('done')
    } catch {
      const box = document.createElement('textarea')
      box.value = text
      document.body.append(box)
      box.select()
      setState(document.execCommand('copy') ? 'done' : 'failed')
      box.remove()
    }
    setTimeout(() => setState(''), 2000)
  }
  return (
    <button type="button" className={className} onClick={copy} aria-label={state ? undefined : label}>
      <span aria-live="polite">{state === 'done' ? 'Copied' : state === 'failed' ? 'Could not copy' : children}</span>
    </button>
  )
}

export function SureButton({ children, sure, busy, onClick, className = 'button' }: { children: ReactNode; sure: string; busy: boolean; onClick: () => unknown; className?: string }) {
  const [asked, setAsked] = useState(false)
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(() => setAsked(false), 6000)
    return () => clearTimeout(timer)
  }, [asked])
  return (
    <button
      type="button"
      className={asked ? `${className} bad` : className}
      disabled={busy}
      onClick={() => {
        setAsked(!asked)
        if (asked) onClick()
      }}
    >
      <span aria-live="polite">{asked ? sure : children}</span>
    </button>
  )
}

export const Chip = ({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'wait' | 'plain'; children: ReactNode }) => <span className={`chip ${tone}`}>{children}</span>

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      <div className="dialog-body">
        <header>
          <h2 id={id}>{title}</h2>
          <button type="button" className="close" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M4 4l12 12M16 4L4 16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

export function Shell({ children, wide, plain }: { children: ReactNode; wide?: boolean; plain?: boolean }) {
  const { info } = useApp()
  return (
    <>
      <header className="top">
        <Logo />
        {!plain && (
          <nav>
            <NavLink to="/check" className="extra">Free checker</NavLink>
            {info.me ? (
              <>
                {info.me.operator && <NavLink to="/operator">Operator</NavLink>}
                <NavLink to="/app" end>My events</NavLink>
                <NavLink to="/app/account">Account</NavLink>
              </>
            ) : (
              <>
                <NavLink to="/login">Log in</NavLink>
                <Link to="/signup" className="button small primary">Start free</Link>
              </>
            )}
          </nav>
        )}
      </header>
      <main className={wide ? 'page wide' : 'page'}>{children}</main>
    </>
  )
}

export const Footer = () => {
  const { info } = useApp()
  return (
    <footer className="foot">
      <p>PakkaPaid is not a payment gateway or a bank. It never holds your money.</p>
      <nav aria-label="More">
        <Link to="/check">Free checker</Link>
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        {info.operatorEmail && <a href={`mailto:${info.operatorEmail}`}>Contact</a>}
      </nav>
    </footer>
  )
}
