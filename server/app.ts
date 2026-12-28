import express, { type NextFunction, type Request, type Response } from 'express'
import { z } from 'zod'
import type { AppInfo } from '../shared/types.ts'
import * as auth from './auth.ts'
import type { Config } from './config.ts'
import { many, one, transaction, type Db } from './db.ts'
import { resetEmail, upiChangedEmail, verifyEmail } from './emails.ts'
import * as events from './events.ts'
import * as gate from './gate.ts'
import { HttpError, notFound } from './http.ts'
import { rateLimit, visitor } from './limit.ts'
import { createSender, enqueue, type Mailer } from './mail.ts'
import { pageRenderer } from './page.ts'
import * as passes from './passes.ts'
import * as registrations from './registrations.ts'

const password = z.string().min(10, 'Use at least 10 characters for the password').max(200)
const personName = z.string().trim().min(2, 'Enter your name or your club’s name').max(80)
const signupBody = z.object({ email: registrations.email, password, name: personName })
const loginBody = z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().max(200) })

const idOf = (req: Request, name = 'id') => {
  const value = Number(req.params[name])
  if (!Number.isSafeInteger(value) || value < 1) throw notFound()
  return value
}
const param = (req: Request, name: string) => String(req.params[name])

export interface Deps {
  db: Db
  config: Config
  mailer: Mailer
  webDir?: string
  limits?: boolean
}

export function createApp({ db, config, mailer, webDir, limits = true }: Deps) {
  const sender = createSender(db, config, mailer)
  const secure = config.baseUrl.startsWith('https:')
  const cookieName = secure ? '__Host-session' : 'session'
  const limit = (max: number, minutes: number, key?: (req: Request) => string) => rateLimit(limits, max, minutes, key)
  const askOperator = config.operator.email ? ` Write to ${config.operator.email}.` : ''
  const emailOf = (req: Request) => String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254)

  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustProxy)

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
    })
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000')
    if (/^\/(r|gate|app|operator|api)(\/|$)/.test(req.path)) res.set('X-Robots-Tag', 'noindex')
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store')
    next()
  })

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true })
  })

  const api = express.Router()
  app.use('/api', api)

  api.use((req, _res, next) => {
    const origin = req.get('origin')
    if (['GET', 'HEAD'].includes(req.method) || !origin || origin === config.baseUrl) return next()
    if (URL.canParse(origin) && new URL(origin).host === req.get('host')) return next()
    throw new HttpError(403, 'This request came from another site')
  })
  api.use(express.json({ limit: '1mb' }))
  api.use((req, _res, next) => {
    req.body ??= {}
    next()
  })

  const sessionToken = (req: Request) =>
    (req.get('cookie') ?? '')
      .split(';')
      .map((c) => c.trim().split('='))
      .find(([name]) => name === cookieName)?.[1]

  const currentUser = async (req: Request) => {
    const token = sessionToken(req)
    return token ? await auth.sessionUser(db, token) : undefined
  }

  const requireUser = async (req: Request, res: Response, next: NextFunction) => {
    const user = await currentUser(req)
    if (!user) throw new HttpError(401, 'You are not logged in any more.')
    res.locals.user = user
    next()
  }
  const userOf = (res: Response) => res.locals.user as auth.User

  const startSession = async (res: Response, userId: number) => {
    const token = await auth.createSession(db, userId)
    res.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: auth.SESSION_DAYS * 86400_000 })
  }

  const sendVerify = async (user: { id: number; email: string }) => {
    if (!mailer.configured) return
    const token = await auth.createAccountToken(db, user.id, 'verify')
    await enqueue(db, { to: user.email }, verifyEmail(`${config.baseUrl}/verify/${token}`))
    sender.kick()
  }

  api.get('/app', async (req, res) => {
    const user = await currentUser(req)
    res.json({
      me: user ? { email: user.email, name: user.name, verified: user.verified_at !== null || !mailer.configured, operator: user.is_operator } : null,
      mail: mailer.configured,
      freePaid: config.operator.upiId ? config.freePaid : null,
      passPaise: config.passPaise,
      operatorEmail: config.operator.email,
    } satisfies AppInfo)
  })

  api.post('/auth/signup', limit(40, 60), async (req, res) => {
    const body = signupBody.parse(req.body)
    const user = await one<{ id: number; email: string }>(
      db,
      'insert into users (email, name, password_hash) values ($1, $2, $3) on conflict (email) do nothing returning id, email',
      [body.email, body.name, await auth.hashPassword(body.password)],
    )
    if (!user) throw new HttpError(409, 'There is already an account with this email. Log in instead.')
    await sendVerify(user)
    await startSession(res, user.id)
    res.status(201).json({ ok: true })
  })

  api.post('/auth/login', limit(60, 15), limit(10, 15, (req) => `${visitor(req)}|${emailOf(req)}`), async (req, res) => {
    const body = loginBody.parse(req.body)
    const user = await one<auth.User>(db, 'select * from users where email = $1', [body.email])
    if (!(await auth.checkPassword(body.password, user?.password_hash))) throw new HttpError(400, 'That email and password do not match.')
    await startSession(res, user!.id)
    res.json({ ok: true })
  })

  api.post('/auth/logout', async (req, res) => {
    const token = sessionToken(req)
    if (token) await db.query('delete from sessions where token_hash = $1', [auth.hashToken(token)])
    res.clearCookie(cookieName, { path: '/', secure, httpOnly: true, sameSite: 'lax' }).json({ ok: true })
  })

  api.post('/auth/verify', limit(30, 15), async (req, res) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(req.body)
    const userId = await auth.useAccountToken(db, token, 'verify')
    if (!userId) throw new HttpError(400, 'This link has expired or was already used. Log in and ask for a new one.')
    await db.query('update users set verified_at = coalesce(verified_at, now()) where id = $1', [userId])
    res.json({ ok: true })
  })

  api.post('/auth/verify/resend', requireUser, limit(5, 60), async (_req, res) => {
    const user = userOf(res)
    if (!user.verified_at) await sendVerify(user)
    res.json({ ok: true })
  })

  api.post('/auth/forgot', limit(20, 60), limit(5, 60, emailOf), async (req, res) => {
    const { email } = z.object({ email: registrations.email }).parse(req.body)
    if (!mailer.configured) throw new HttpError(409, 'This server cannot send email, so the password cannot be reset here.')
    const user = await one<{ id: number; email: string }>(db, 'select id, email from users where email = $1', [email])
    if (user) {
      const token = await auth.createAccountToken(db, user.id, 'reset')
      await enqueue(db, { to: user.email }, resetEmail(`${config.baseUrl}/reset/${token}`))
      sender.kick()
    }
    res.json({ ok: true })
  })

  api.post('/auth/reset', limit(20, 60), async (req, res) => {
    const body = z.object({ token: z.string().max(100), password }).parse(req.body)
    const hash = await auth.hashPassword(body.password)
    const userId = await transaction(db, async (tx) => {
      const id = await auth.useAccountToken(tx, body.token, 'reset')
      if (!id) return null
      await tx.query('update users set password_hash = $2, verified_at = coalesce(verified_at, now()) where id = $1', [id, hash])
      await tx.query('delete from sessions where user_id = $1', [id])
      return id
    })
    if (!userId) throw new HttpError(400, 'This link has expired or was already used. Ask for a new one.')
    await startSession(res, userId)
    res.json({ ok: true })
  })

  api.put('/auth/account', requireUser, limit(20, 60), async (req, res) => {
    const body = z.object({ name: personName, password: z.string().max(200).default(''), newPassword: z.union([z.literal(''), password]).default('') }).parse(req.body)
    const user = userOf(res)
    if (body.newPassword) {
      if (!(await auth.checkPassword(body.password, user.password_hash))) throw new HttpError(403, 'Your current password is not right.')
      await db.query('update users set password_hash = $2 where id = $1', [user.id, await auth.hashPassword(body.newPassword)])
      await db.query('delete from sessions where user_id = $1 and token_hash <> $2', [user.id, auth.hashToken(sessionToken(req)!)])
    }
    await db.query('update users set name = $2 where id = $1', [user.id, body.name])
    res.json({ ok: true })
  })

  api.put('/auth/email', requireUser, limit(10, 60), async (req, res) => {
    const body = z.object({ email: registrations.email, password: z.string().max(200) }).parse(req.body)
    const user = userOf(res)
    if (user.verified_at) throw new HttpError(409, 'This email is already confirmed.')
    if (!(await auth.checkPassword(body.password, user.password_hash))) throw new HttpError(403, 'That password is not right.')
    await transaction(db, async (tx) => {
      if (await one(tx, 'select 1 from users where email = $1 and id <> $2', [body.email, user.id])) throw new HttpError(409, 'There is already an account with this email. Log in there instead.')
      const changed = await one(tx, 'update users set email = $2 where id = $1 and verified_at is null returning id', [user.id, body.email])
      if (!changed) throw new HttpError(409, 'This email is already confirmed.')
      await tx.query('delete from account_tokens where user_id = $1', [user.id])
    })
    await sendVerify({ id: user.id, email: body.email })
    res.json({ ok: true })
  })

  api.delete('/auth/account', requireUser, limit(10, 60), async (req, res) => {
    const body = z.object({ password: z.string().max(200) }).parse(req.body)
    const user = userOf(res)
    if (user.blocked_at) throw new HttpError(403, `This account is blocked.${askOperator} We will delete it for you.`)
    if (!(await auth.checkPassword(body.password, user.password_hash))) throw new HttpError(403, 'That password is not right.')
    await transaction(db, async (tx) => {
      await tx.query('select 1 from users where id = $1 for update', [user.id])
      const own = await many<{ id: number; blocked: boolean }>(tx, 'select id, blocked_at is not null as blocked from events where user_id = $1 order by id for no key update', [user.id])
      if (own.some((event) => event.blocked)) throw new HttpError(403, `One of your event pages was taken down, so the account cannot be deleted now.${askOperator}`)
      await events.removeEvents(tx, own.map(({ id }) => id))
      await tx.query('delete from users where id = $1', [user.id])
    })
    res.clearCookie(cookieName, { path: '/', secure, httpOnly: true, sameSite: 'lax' }).json({ ok: true })
  })

  api.get('/events/:slug', async (req, res) => {
    res.json(await events.publicEvent(db, param(req, 'slug'), (await currentUser(req))?.id ?? null))
  })

  api.get('/events/:slug/poster', async (req, res) => {
    const picture = await events.poster(db, param(req, 'slug'), () => currentUser(req))
    res.set({
      'Content-Type': picture.poster_type, 'Cache-Control': picture.draft ? 'private, no-store' : 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'",
    })
    res.send(picture.poster)
  })

  api.post('/events/:slug/registrations', limit(3000, 10), limit(600, 10, (req) => `${visitor(req)}|${param(req, 'slug').slice(0, 60)}`), async (req, res) => {
    const body = registrations.registrationBody.parse(req.body)
    const token = await registrations.register(db, param(req, 'slug'), body, (await currentUser(req))?.id ?? null)
    res.status(201).json({ token })
  })

  api.post('/events/:slug/find', limit(200, 60), limit(3, 60, (req) => `${param(req, 'slug').slice(0, 60)}|${emailOf(req)}`), async (req, res) => {
    const body = z.object({ email: registrations.email }).parse(req.body)
    if (!mailer.configured) throw new HttpError(409, 'This server cannot send email. Ask the organiser for your link.')
    await registrations.sendLinks(db, config, param(req, 'slug'), body.email)
    sender.kick()
    res.json({ ok: true })
  })

  api.post('/events/:slug/report', limit(20, 60), async (req, res) => {
    await passes.report(db, param(req, 'slug'), passes.reportBody.parse(req.body))
    res.json({ ok: true })
  })

  api.get('/registrations/:token', async (req, res) => {
    res.json(await registrations.ticketPage(db, param(req, 'token')))
  })

  api.post('/registrations/:token/payments', limit(1500, 10), async (req, res) => {
    await registrations.addPayment(db, param(req, 'token'), registrations.paymentBody.parse(req.body))
    res.json(await registrations.ticketPage(db, param(req, 'token')))
  })

  api.delete('/registrations/:token/payments/:ref', limit(1500, 10), async (req, res) => {
    await registrations.removePayment(db, param(req, 'token'), param(req, 'ref'))
    res.json(await registrations.ticketPage(db, param(req, 'token')))
  })

  const my = express.Router()
  api.use('/my', requireUser, my)

  my.get('/events', async (_req, res) => {
    res.json(await events.listEvents(db, userOf(res).id))
  })

  const notBlocked = (user: auth.User) => {
    if (user.blocked_at) throw new HttpError(403, `This account cannot publish events.${askOperator}`)
  }

  my.post('/events', limit(60, 60), async (req, res) => {
    notBlocked(userOf(res))
    const id = await events.createEvent(db, userOf(res).id, events.eventBody.parse(req.body))
    res.status(201).json({ id })
  })

  my.get('/events/:id', async (req, res) => {
    res.json(await events.eventForOwner(db, userOf(res).id, idOf(req)))
  })

  my.put('/events/:id', limit(300, 60), async (req, res) => {
    const user = userOf(res)
    const id = idOf(req)
    const body = events.eventBody.parse(req.body)
    const { upiChanged } = await events.updateEvent(db, user.id, id, body, (given) => auth.checkPassword(given, user.password_hash))
    if (upiChanged && mailer.configured) {
      await enqueue(db, { to: user.email }, upiChangedEmail(body.title, body.upiId, `${config.baseUrl}/app/events/${id}/edit`))
      sender.kick()
    }
    res.json(await events.eventForOwner(db, user.id, id))
  })

  my.delete('/events/:id', async (req, res) => {
    await events.deleteEvent(db, userOf(res).id, idOf(req))
    res.json({ ok: true })
  })

  my.post('/events/:id/status', async (req, res) => {
    const { status } = z.object({ status: z.enum(['live', 'closed']) }).parse(req.body)
    const user = userOf(res)
    if (status === 'live') notBlocked(user)
    if (status === 'live' && mailer.configured && !user.verified_at) throw new HttpError(403, 'Confirm your email first. We sent you a link.')
    await events.setStatus(db, user.id, idOf(req), status)
    res.json(await events.eventForOwner(db, user.id, idOf(req)))
  })

  my.put('/events/:id/poster', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '700kb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'Use a JPG, PNG or WebP picture.')
    await events.setPoster(db, userOf(res).id, idOf(req), req.body)
    res.json(await events.eventForOwner(db, userOf(res).id, idOf(req)))
  })

  my.delete('/events/:id/poster', async (req, res) => {
    await events.setPoster(db, userOf(res).id, idOf(req), null)
    res.json(await events.eventForOwner(db, userOf(res).id, idOf(req)))
  })

  my.post('/events/:id/gate', async (req, res) => {
    await events.newGateLink(db, userOf(res).id, idOf(req))
    res.json(await events.eventForOwner(db, userOf(res).id, idOf(req)))
  })

  my.get('/events/:id/registrations', async (req, res) => {
    res.json(await registrations.listRegistrations(db, userOf(res).id, idOf(req)))
  })

  my.post('/events/:id/confirm', async (req, res) => {
    const result = await registrations.confirm(db, config, mailer.configured, userOf(res).id, idOf(req), registrations.confirmBody.parse(req.body))
    sender.kick()
    res.json(result)
  })

  my.post('/events/:id/tickets', async (req, res) => {
    if (!mailer.configured) throw new HttpError(409, 'This server cannot send email. Send the link on WhatsApp instead.')
    if (!userOf(res).verified_at) throw new HttpError(403, 'Confirm your email first. We sent you a link.')
    const result = await registrations.sendTickets(db, config, userOf(res).id, idOf(req), registrations.ticketsBody.parse(req.body))
    sender.kick()
    res.json(result)
  })

  my.post('/events/:id/problems', async (req, res) => {
    const result = await registrations.markProblems(db, config, mailer.configured, userOf(res).id, idOf(req), registrations.problemsBody.parse(req.body))
    sender.kick()
    res.json(result)
  })

  my.post('/events/:id/change', async (req, res) => {
    res.json(await registrations.changeRegistrations(db, config, userOf(res).id, idOf(req), registrations.changeBody.parse(req.body)))
  })

  my.post('/events/:id/checks', async (req, res) => {
    await registrations.saveCheck(db, userOf(res).id, idOf(req), registrations.checkBody.parse(req.body))
    res.json({ ok: true })
  })

  my.get('/events/:id/pass', async (req, res) => {
    res.json(await passes.passInfo(db, config, userOf(res).id, idOf(req)))
  })

  my.post('/events/:id/pass', limit(20, 60), async (req, res) => {
    await passes.buyPass(db, config, userOf(res).id, idOf(req), passes.purchaseBody.parse(req.body))
    res.json(await events.eventForOwner(db, userOf(res).id, idOf(req)))
  })

  my.put('/registrations/:id', async (req, res) => {
    await registrations.changePerson(db, userOf(res).id, idOf(req), registrations.personBody.parse(req.body))
    res.json({ ok: true })
  })

  my.get('/registrations/:id/history', async (req, res) => {
    res.json(await registrations.history(db, userOf(res).id, idOf(req)))
  })

  const door = express.Router({ mergeParams: true })
  api.use('/gate/:token', limit(10_000, 10), door)
  door.get('/', async (req, res) => {
    res.json(await gate.gateInfo(db, param(req, 'token')))
  })
  door.post('/scan', async (req, res) => {
    res.json(await gate.scan(db, param(req, 'token'), gate.scanBody.parse(req.body)))
  })
  door.get('/people', async (req, res) => {
    res.json(await gate.searchGate(db, param(req, 'token'), String(req.query.q ?? '').slice(0, 80)))
  })
  door.post('/enter', async (req, res) => {
    res.json(await gate.enter(db, param(req, 'token'), gate.enterBody.parse(req.body)))
  })
  door.post('/undo', async (req, res) => {
    res.json(await gate.undoEnter(db, param(req, 'token'), gate.enterBody.parse(req.body)))
  })

  const operator = express.Router()
  api.use(
    '/operator',
    requireUser,
    (_req, res, next) => {
      if (!userOf(res).is_operator) throw notFound()
      next()
    },
    operator,
  )
  operator.get('/', async (req, res) => {
    res.json({ purchases: await passes.listPurchases(db), reports: await passes.listReports(db), address: req.ip })
  })
  operator.post('/purchases', async (req, res) => {
    await passes.decidePurchases(db, passes.decideBody.parse(req.body))
    res.json({ ok: true })
  })
  operator.post('/events/:id/block', async (req, res) => {
    await passes.blockEvent(db, idOf(req), passes.blockBody.parse(req.body).blocked)
    res.json({ ok: true })
  })
  operator.post('/reports/:id/block', async (req, res) => {
    await passes.blockOrganiser(db, idOf(req), passes.blockBody.parse(req.body).blocked)
    res.json({ ok: true })
  })
  operator.post('/reports/:id/close', async (req, res) => {
    await passes.closeReport(db, idOf(req))
    res.json({ ok: true })
  })

  api.use(() => {
    throw notFound('This address')
  })

  if (webDir) {
    const pages = pageRenderer(db, webDir, config.baseUrl)
    app.use(
      express.static(webDir, {
        index: false,
        setHeaders: (res, file) => {
          if (/[\\/]assets[\\/]/.test(file)) res.set('Cache-Control', 'public, max-age=31536000, immutable')
        },
      }),
    )
    app.get('/e/:slug', async (req, res) => {
      const html = await pages.event(param(req, 'slug'))
      res.status(html ? 200 : 404).set('Cache-Control', 'no-cache').type('html').send(html ?? pages.home)
    })
    app.get('/{*path}', (req, res, next) => {
      if (/\.[a-z0-9]{2,5}$/i.test(req.path)) return next()
      res.set('Cache-Control', 'no-cache').type('html').send(pages.home)
    })
  }

  app.use((_req, res) => {
    res.status(404).type('text').send('Not found')
  })

  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error)
    if (error instanceof z.ZodError) return void res.status(400).json({ error: error.issues[0]?.message ?? 'Check the form', field: error.issues[0]?.path.join('.') ?? '' })
    if (error instanceof HttpError) return void res.status(error.status).json({ error: error.message, ...error.extra })
    const status = (error as { status?: number }).status
    if (status === 413) return void res.status(413).json({ error: 'That file is too big.' })
    if (status && status >= 400 && status < 500) return void res.status(status).json({ error: 'That request could not be read.' })
    console.error(`${req.method} ${req.path.replace(/[\w-]{20,}/g, '…')} failed:`, error)
    res.status(500).json({ error: 'Something went wrong on our side. Try again in a minute.' })
  })

  return { app, sender }
}
