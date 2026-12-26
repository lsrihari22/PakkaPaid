const zone = 'Asia/Kolkata'
const full = new Intl.DateTimeFormat('en-IN', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const clock = new Intl.DateTimeFormat('en-IN', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true })
const short = new Intl.DateTimeFormat('en-IN', { timeZone: zone, day: 'numeric', month: 'short' })
const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })

export const longDate = (value: string | Date) => full.format(new Date(value))
export const timeOf = (value: string | Date) => clock.format(new Date(value)).toLowerCase().replace('.00', '')
export const longDateTime = (value: string | Date) => `${longDate(value)}, ${timeOf(value)}`
export const shortDate = (value: string | Date) => short.format(new Date(typeof value === 'string' && value.length === 10 ? `${value}T12:00:00+05:30` : value))
export const indiaDay = (value: string | Date = new Date()) => parts.format(new Date(value))

export const toLocalInput = (value: string) => new Date(Date.parse(value) + 5.5 * 3600_000).toISOString().slice(0, 16)
export const fromLocalInput = (value: string) => `${value.slice(0, 16)}:00+05:30`
