import { readFileSync } from 'node:fs'
import path from 'node:path'
import { longDateTime } from '../shared/dates.ts'
import { one, type Db } from './db.ts'

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export function pageRenderer(db: Db, webDir: string, baseUrl: string) {
  const template = readFileSync(path.join(webDir, 'index.html'), 'utf8')
  const fill = (title: string, description: string, url: string, image: string) =>
    template
      .replace(/<title>[^<]*<\/title>/, () => `<title>${escape(title)}</title>`)
      .replace(/<meta name="description"[^>]*>/, () =>
        [
          `<meta name="description" content="${escape(description)}">`,
          `<meta property="og:title" content="${escape(title)}">`,
          `<meta property="og:description" content="${escape(description)}">`,
          `<meta property="og:image" content="${escape(image)}">`,
          `<meta property="og:url" content="${escape(url)}">`,
          '<meta property="og:type" content="website">',
          '<meta name="twitter:card" content="summary_large_image">',
        ].join('\n    '),
      )
  const home = fill(
    'PakkaPaid: know who really paid',
    'Collect event fees on your own UPI ID, then drop in your bank statement to see which payments are real.',
    baseUrl,
    `${baseUrl}/og.png`,
  )

  return {
    home,
    async event(slug: string) {
      const event = await one<{ title: string; description: string; venue: string; starts_at: Date; poster_tag: string | null }>(
        db,
        `select title, description, venue, starts_at, poster_tag from events where slug = $1 and status <> 'draft' and blocked_at is null`,
        [slug],
      )
      if (!event) return null
      const when = `${longDateTime(event.starts_at)}${event.venue ? `, ${event.venue}` : ''}`
      const about = event.description.replace(/\s+/g, ' ').slice(0, 140)
      return fill(
        event.title,
        about ? `${when}. ${about}` : when,
        `${baseUrl}/e/${slug}`,
        event.poster_tag ? `${baseUrl}/api/events/${slug}/poster?v=${event.poster_tag}` : `${baseUrl}/og.png`,
      )
    },
  }
}
