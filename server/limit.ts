import { isIPv6 } from 'node:net'
import type { RequestHandler } from 'express'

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

export function rateLimit(enabled: boolean, max: number, minutes: number, extraKey?: (body: any) => string): RequestHandler {
  const hits = new Map<string, { count: number; until: number }>()
  return (req, res, next) => {
    if (!enabled) return next()
    const now = Date.now()
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k)
    const key = `${network(req.ip)}|${extraKey?.(req.body) ?? ''}`
    let hit = hits.get(key)
    if (!hit || hit.until <= now) hits.set(key, (hit = { count: 0, until: now + minutes * 60_000 }))
    if (++hit.count <= max) return next()
    res.setHeader('Retry-After', Math.ceil((hit.until - now) / 1000))
    res.status(429).json({ error: 'Too many tries. Wait a few minutes and try again.' })
  }
}
