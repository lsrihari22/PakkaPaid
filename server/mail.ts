import nodemailer from 'nodemailer'
import type { Config } from './config.ts'
import { one, type Db, type Queryable } from './db.ts'
import type { Message } from './emails.ts'
import { qrPng } from './png.ts'

export interface Outgoing {
  from: { name: string; address: string }
  to: string
  replyTo?: string
  subject: string
  text: string
  html: string
  qr?: Buffer
}

export interface Mailer {
  configured: boolean
  address: string
  send(message: Outgoing): Promise<void>
}

export function smtpMailer(config: Config): Mailer {
  const address = /<([^>]+)>/.exec(config.mailFrom)?.[1] ?? config.mailFrom
  if (!config.smtpUrl) return { configured: false, address, send: () => Promise.reject(new Error('Email is not set up')) }
  const transport = nodemailer.createTransport(config.smtpUrl, {})
  return {
    configured: true,
    address,
    async send({ to, qr, ...rest }) {
      await transport.sendMail({
        ...rest,
        to: { name: '', address: to },
        attachments: qr ? [{ filename: 'ticket.png', content: qr, cid: 'ticket', contentType: 'image/png' }] : [],
      })
    },
  }
}

export interface Envelope {
  to: string
  kind?: 'account' | 'links' | 'ticket' | 'problem'
  registrationId?: number
  organiserId?: number
  replyTo?: string
}

export function enqueue(db: Queryable, envelope: Envelope, message: Message) {
  return db.query(
    `insert into emails (kind, registration_id, organiser_id, recipient, reply_to, subject, body_text, body_html, qr) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      envelope.kind ?? 'account', envelope.registrationId ?? null, envelope.organiserId ?? null, envelope.to, envelope.replyTo ?? '',
      message.subject, message.text, message.html, message.qr ?? null,
    ],
  )
}

interface Queued {
  id: number
  recipient: string
  reply_to: string
  subject: string
  body_text: string
  body_html: string
  qr: string | null
  attempts: number
}

const RETRY_MINUTES = [1, 5, 30, 120, 360, 720, 1440]
const KEPT_FOR_ACCOUNTS = 0.1
const LONGEST_WAIT = 6 * 3600_000

export function createSender(db: Db, config: Config, mailer: Mailer) {
  let running: Promise<void> | null = null
  let again = false
  let stopping = false
  let timer: NodeJS.Timeout | undefined

  const wakeAt = (at: Date | null | undefined) => {
    clearTimeout(timer)
    if (!at || stopping) return
    timer = setTimeout(kick, Math.min(LONGEST_WAIT, Math.max(1000, at.getTime() - Date.now())))
    timer.unref()
  }

  async function allowance() {
    const limit = config.mailDailyLimit
    if (!limit) return { any: true, people: true, until: null }
    const { sent, until } = (await one<{ sent: number; until: Date | null }>(
      db,
      `select count(*) as sent, min(sent_at) + interval '24 hours' as until from emails where status = 'sent' and sent_at > now() - interval '24 hours'`,
    ))!
    return { any: sent < limit, people: sent < limit - Math.ceil(limit * KEPT_FOR_ACCOUNTS), until }
  }

  async function flush() {
    while (!stopping) {
      const { any, people, until } = await allowance()
      if (!any) return wakeAt(until)
      const mail = await one<Queued>(
        db,
        `update emails set attempts = attempts + 1, next_attempt_at = now() + interval '10 minutes'
         where id = (
           select id from emails where status = 'queued' and next_attempt_at <= now() and ($1 or kind = 'account')
           order by kind <> 'account', next_attempt_at, id limit 1 for update skip locked
         ) returning *`,
        [people],
      )
      if (!mail) {
        const next = await one<{ at: Date | null }>(db, `select min(next_attempt_at) as at from emails where status = 'queued' and ($1 or kind = 'account')`, [people])
        const times = [next?.at, people ? null : until].flatMap((at) => (at ? [at.getTime()] : []))
        return wakeAt(times.length ? new Date(Math.min(...times)) : null)
      }
      try {
        await mailer.send({
          from: { name: 'PakkaPaid', address: mailer.address },
          to: mail.recipient,
          replyTo: mail.reply_to || undefined,
          subject: mail.subject,
          text: mail.body_text,
          html: mail.body_html,
          qr: mail.qr ? qrPng(mail.qr) : undefined,
        })
        await db.query(`update emails set status = 'sent', sent_at = now(), body_text = '', body_html = '', qr = null where id = $1`, [mail.id])
      } catch (error) {
        const { command, responseCode, message } = error as Error & { command?: string; responseCode?: number }
        const refused = command === 'RCPT TO' && (responseCode ?? 0) >= 500
        const wait = refused ? undefined : RETRY_MINUTES[mail.attempts - 1]
        console.error(`Email ${mail.id} failed (attempt ${mail.attempts}): ${message}`)
        if (wait === undefined) {
          await db.query(`update emails set status = 'failed', body_text = '', body_html = '', qr = null where id = $1`, [mail.id])
        } else {
          await db.query('update emails set next_attempt_at = now() + make_interval(mins => $2) where id = $1', [mail.id, wait])
        }
      }
    }
  }

  function kick() {
    if (!mailer.configured || stopping) return
    if (running) {
      again = true
      return
    }
    running = flush()
      .catch((error) => console.error('Email queue stopped:', (error as Error).message))
      .finally(() => {
        running = null
        if (again) {
          again = false
          kick()
        }
      })
  }

  return {
    kick,
    async settled() {
      while (running) await running
    },
    async stop() {
      stopping = true
      clearTimeout(timer)
      await running
    },
  }
}

export type Sender = ReturnType<typeof createSender>
