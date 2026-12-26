import { existsSync } from 'node:fs'
import { z } from 'zod'
import { UPI_ID } from '../shared/upi.ts'

const blank = (value: unknown) => (value === '' ? undefined : value)
const text = z.preprocess(blank, z.string().trim().optional())
const number = (fallback: number, min = 0) => z.preprocess(blank, z.coerce.number().int().min(min).default(fallback))

const schema = z.object({
  DATABASE_URL: z.preprocess(blank, z.string().default('postgres://pakkapaid:pakkapaid@127.0.0.1:5546/pakkapaid')),
  PORT: number(4420),
  HOST: text,
  BASE_URL: text,
  RENDER_EXTERNAL_URL: text,
  TRUST_PROXY: number(0),
  SMTP_URL: text,
  MAIL_FROM: text,
  MAIL_DAILY_LIMIT: number(0),
  OPERATOR_UPI_ID: text,
  OPERATOR_NAME: text,
  OPERATOR_EMAIL: text,
  FREE_PAID_REGISTRATIONS: number(50),
  PASS_RUPEES: number(299, 1),
})

export interface Config {
  databaseUrl: string
  port: number
  host: string | undefined
  baseUrl: string
  trustProxy: number
  smtpUrl: string | undefined
  mailFrom: string
  mailDailyLimit: number
  operator: { upiId: string; name: string; email: string }
  freePaid: number
  passPaise: number
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) throw new Error(`Check the settings: ${z.prettifyError(parsed.error)}`)
  const e = parsed.data
  const baseUrl = (e.BASE_URL ?? e.RENDER_EXTERNAL_URL ?? `http://localhost:${e.PORT}`).replace(/\/+$/, '')
  if (!URL.canParse(baseUrl)) throw new Error(`BASE_URL is not a web address: ${baseUrl}`)
  if (e.OPERATOR_UPI_ID && !UPI_ID.test(e.OPERATOR_UPI_ID)) throw new Error(`OPERATOR_UPI_ID is not a UPI ID: ${e.OPERATOR_UPI_ID}`)
  if (e.SMTP_URL && !e.MAIL_FROM) throw new Error('SMTP_URL is set, so MAIL_FROM is needed too')
  return {
    databaseUrl: e.DATABASE_URL,
    port: e.PORT,
    host: e.HOST,
    baseUrl,
    trustProxy: e.TRUST_PROXY,
    smtpUrl: e.SMTP_URL,
    mailFrom: e.MAIL_FROM ?? 'PakkaPaid <noreply@localhost>',
    mailDailyLimit: e.MAIL_DAILY_LIMIT,
    operator: { upiId: e.OPERATOR_UPI_ID ?? '', name: e.OPERATOR_NAME ?? 'PakkaPaid', email: e.OPERATOR_EMAIL ?? '' },
    freePaid: e.FREE_PAID_REGISTRATIONS,
    passPaise: e.PASS_RUPEES * 100,
  }
}

export function loadEnvFile() {
  if (existsSync('.env')) process.loadEnvFile('.env')
}
