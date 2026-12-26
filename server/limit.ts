import { isIPv6 } from 'node:net'
import type { Request, RequestHandler } from 'express'

function network(ip = '') {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (v4) return v4[1]!
  if (!isIPv6(ip)) return ip
  const [head = '', tail = ''] = ip.split('%')[0]!.split('::')
  const left = head.split(':').filter(Boolean)
  const right = tail.split(':').filter(Boolean)
  const full = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return full.slice(0, 4).join(':')
}

export const visitor = (req: Request) => network(req.ip)

export function rateLimit(enabled: boolean, max: number, minutes: number, keyOf: (req: Request) => string = visitor): RequestHandler {
  const hits = new Map<string, { count: number; until: number }>()
  return (req, res, next) => {
    if (!enabled) return next()
    const now = Date.now()
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k)
    const key = keyOf(req)
    let hit = hits.get(key)
    if (!hit || hit.until <= now) hits.set(key, (hit = { count: 0, until: now + minutes * 60_000 }))
    if (++hit.count <= max) return next()
    const seconds = Math.ceil((hit.until - now) / 1000)
    res.setHeader('Retry-After', seconds)
    res.status(429).json({ error: `Too many tries. Try again in ${seconds > 60 ? `${Math.ceil(seconds / 60)} minutes` : 'a minute'}.` })
  }
}
