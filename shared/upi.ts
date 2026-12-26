export const UPI_ID = /^[a-z0-9][a-z0-9._-]{1,254}@[a-z][a-z0-9]{1,63}$/i

export interface UpiPayment {
  upiId: string
  payeeName: string
  paise: number
  note: string
}

export function upiLink({ upiId, payeeName, paise, note }: UpiPayment) {
  const parts = [`pa=${encodeURIComponent(upiId).replace('%40', '@')}`, `pn=${encodeURIComponent(payeeName)}`]
  if (paise > 0) parts.push(`am=${(paise / 100).toFixed(2)}`)
  parts.push('cu=INR')
  if (note) parts.push(`tn=${encodeURIComponent(note)}`)
  return `upi://pay?${parts.join('&')}`
}

export const MAX_UPI_PAISE = 1_00_000_00
