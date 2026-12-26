export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly data: { field?: string; needPassword?: boolean } = {},
  ) {
    super(message)
  }
}

export async function api<T = void>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const raw = body instanceof Blob
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': raw ? body.type : 'application/json' },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  }).catch(() => {
    throw new ApiError(0, 'No connection. Check your internet and try again.')
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, data?.error ?? 'Something went wrong. Please try again.', data ?? {})
  return data as T
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong')

export const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

export function whatsApp(phone: string, text: string) {
  const digits = phone.replace(/\D/g, '')
  const number = phone.startsWith('+') || digits.length > 10 ? digits : digits.length === 10 ? `91${digits}` : ''
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`
}

export function saveFile(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const mineKey = (slug: string) => `mine:${slug}`

export function myRegistrations(slug: string): { token: string; name: string }[] {
  try {
    const value = JSON.parse(localStorage.getItem(mineKey(slug)) ?? '[]')
    return Array.isArray(value) ? value.filter((one) => typeof one?.token === 'string' && typeof one?.name === 'string') : []
  } catch {
    return []
  }
}

export function rememberRegistration(slug: string, token: string, name: string) {
  try {
    const others = myRegistrations(slug).filter((one) => one.token !== token)
    localStorage.setItem(mineKey(slug), JSON.stringify([{ token, name }, ...others].slice(0, 10)))
  } catch {
    return
  }
}
