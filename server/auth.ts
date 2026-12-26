import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto'
import { one, type Queryable } from './db.ts'

export interface User {
  id: number
  email: string
  name: string
  password_hash: string
  verified_at: Date | null
  is_operator: boolean
  blocked_at: Date | null
}

export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url')
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

const CLEAR_LETTERS = 'ACDEFGHJKMNPQRTUVWXY34679'
export const newCode = (length: number) => Array.from({ length }, () => CLEAR_LETTERS[randomInt(CLEAR_LETTERS.length)]).join('')

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  )
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return `${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`
}

const decoy = hashPassword(newToken())

export async function checkPassword(password: string, stored: string | undefined) {
  const [salt, key] = (stored ?? (await decoy)).split(':').map((s) => Buffer.from(s, 'base64'))
  const matches = timingSafeEqual(await derive(password, salt!), key!)
  return matches && stored !== undefined
}

export const SESSION_DAYS = 30

export async function createSession(db: Queryable, userId: number) {
  const token = newToken()
  await db.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`, [
    hashToken(token), userId, SESSION_DAYS,
  ])
  return token
}

export const sessionUser = (db: Queryable, token: string) =>
  one<User>(db, 'select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()', [hashToken(token)])

export async function createAccountToken(db: Queryable, userId: number, kind: 'verify' | 'reset') {
  const token = newToken()
  await db.query('delete from account_tokens where user_id = $1 and kind = $2', [userId, kind])
  await db.query('insert into account_tokens (token_hash, user_id, kind, expires_at) values ($1, $2, $3, now() + make_interval(hours => $4))', [
    hashToken(token), userId, kind, kind === 'verify' ? 48 : 1,
  ])
  return token
}

export async function useAccountToken(db: Queryable, token: string, kind: 'verify' | 'reset') {
  const row = await one<{ user_id: number; valid: boolean }>(
    db,
    'delete from account_tokens where token_hash = $1 and kind = $2 returning user_id, expires_at > now() as valid',
    [hashToken(token), kind],
  )
  return row?.valid ? row.user_id : null
}
