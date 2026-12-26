import '@fontsource-variable/anek-latin/standard.css'
import { lazy, StrictMode, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router'
import type { AppInfo } from '../../shared/types.ts'
import { api, errorText } from './api.ts'
import { EventPage } from './pages/event.tsx'
import { TicketView } from './pages/ticket.tsx'
import { AppContext, Loading, Shell, useTitle } from './ui.tsx'
import './style.css'

const Landing = lazy(() => import('./pages/landing.tsx').then((m) => ({ default: m.Landing })))
const CheckForm = lazy(() => import('./pages/check-form.tsx').then((m) => ({ default: m.CheckForm })))
const Gate = lazy(() => import('./pages/gate.tsx').then((m) => ({ default: m.Gate })))
const Events = lazy(() => import('./pages/events.tsx').then((m) => ({ default: m.Events })))
const Editor = lazy(() => import('./pages/editor.tsx').then((m) => ({ default: m.Editor })))
const Manage = lazy(() => import('./pages/manage.tsx').then((m) => ({ default: m.Manage })))
const CheckEvent = lazy(() => import('./pages/check-event.tsx').then((m) => ({ default: m.CheckEvent })))
const Operator = lazy(() => import('./pages/operator.tsx').then((m) => ({ default: m.Operator })))
const accountPages = () => import('./pages/account.tsx')
const Login = lazy(() => accountPages().then((m) => ({ default: m.Login })))
const Signup = lazy(() => accountPages().then((m) => ({ default: m.Signup })))
const Forgot = lazy(() => accountPages().then((m) => ({ default: m.Forgot })))
const Reset = lazy(() => accountPages().then((m) => ({ default: m.Reset })))
const Verify = lazy(() => accountPages().then((m) => ({ default: m.Verify })))
const Account = lazy(() => accountPages().then((m) => ({ default: m.Account })))
const Privacy = lazy(() => import('./pages/legal.tsx').then((m) => ({ default: m.Privacy })))
const Terms = lazy(() => import('./pages/legal.tsx').then((m) => ({ default: m.Terms })))

function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => {
    scrollTo(0, 0)
  }, [pathname])
  return null
}

const nextPage = (search: string) => {
  const next = new URLSearchParams(search).get('next') ?? ''
  return /^\/(app|operator)(\/|$)/.test(next) ? next : '/app'
}

function NotFound() {
  useTitle('Page not found')
  return (
    <Shell>
      <div className="empty">
        <h1>Page not found</h1>
        <p>Check the address, or go back to the <Link to="/">start</Link>.</p>
      </div>
    </Shell>
  )
}

function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState('')
  const { pathname, search } = useLocation()
  const refresh = useCallback(async () => {
    try {
      setInfo(await api<AppInfo>('/app'))
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }, [])
  useEffect(() => void refresh(), [refresh])

  if (!info) {
    return error ? (
      <main className="page">
        <div className="empty">
          <h1>PakkaPaid did not load</h1>
          <p role="alert">{error}</p>
          <button type="button" className="button" onClick={refresh}>Try again</button>
        </div>
      </main>
    ) : (
      <Loading />
    )
  }
  const guard = (page: ReactNode) => (info.me ? page : <Navigate to={`/login?next=${encodeURIComponent(pathname)}`} replace />)
  const guest = (page: ReactNode, to: string) => (info.me ? <Navigate to={to} replace /> : page)
  return (
    <AppContext.Provider value={{ info, refresh }}>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/check" element={<CheckForm />} />
          <Route path="/e/:slug" element={<EventPage />} />
          <Route path="/r/:token" element={<TicketView />} />
          <Route path="/gate/:token" element={<Gate />} />
          <Route path="/login" element={guest(<Login />, nextPage(search))} />
          <Route path="/signup" element={guest(<Signup />, '/app/new')} />
          <Route path="/forgot" element={<Forgot />} />
          <Route path="/reset/:token" element={<Reset />} />
          <Route path="/verify/:token" element={<Verify />} />
          <Route path="/app" element={guard(<Events />)} />
          <Route path="/app/new" element={guard(<Editor />)} />
          <Route path="/app/account" element={guard(<Account />)} />
          <Route path="/app/events/:id" element={guard(<Manage />)} />
          <Route path="/app/events/:id/edit" element={guard(<Editor />)} />
          <Route path="/app/events/:id/check" element={guard(<CheckEvent />)} />
          <Route path="/operator" element={guard(info.me?.operator ? <Operator /> : <NotFound />)} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </AppContext.Provider>
  )
}

addEventListener('vite:preloadError', () => {
  const last = Number(sessionStorage.getItem('reloaded') ?? 0)
  if (Date.now() - last < 60_000) return
  sessionStorage.setItem('reloaded', String(Date.now()))
  location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ScrollToTop />
      <App />
    </BrowserRouter>
  </StrictMode>,
)
