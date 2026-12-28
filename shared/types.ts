export type EventStatus = 'draft' | 'live' | 'closed'
export type State = 'unpaid' | 'checking' | 'confirmed' | 'problem' | 'cancelled'
export type Problem = 'missing' | 'short' | 'reused' | 'noref'
export type ConfirmedHow = 'statement' | 'manual' | 'free'

export interface Question {
  id: string
  label: string
  required: boolean
  options: string[]
}

export interface Me {
  email: string
  name: string
  verified: boolean
  operator: boolean
}

export interface AppInfo {
  me: Me | null
  mail: boolean
  freePaid: number | null
  passPaise: number
  operatorEmail: string
}

export interface PublicTicket {
  id: number
  name: string
  pricePaise: number
  left: number | null
}

export interface PublicEvent {
  slug: string
  title: string
  description: string
  venue: string
  startsAt: string
  closesAt: string | null
  organiser: string
  contact: string
  poster: string | null
  questions: Question[]
  tickets: PublicTicket[]
  closed: Closed
  preview: boolean
}

export interface TicketPage {
  event: {
    slug: string
    title: string
    venue: string
    startsAt: string
    contact: string
    organiser: string
    cancelled: boolean
  }
  pay: { upiId: string; payeeName: string; business: boolean }
  name: string
  email: string
  code: string
  ticket: string
  quantity: number
  amountPaise: number
  state: State
  problem: Problem | null
  paidPaise: number | null
  refs: string[]
  payerName: string
  gateCode: string | null
  entered: number
  heldUntil: string | null
  soldOut: boolean
  closed: boolean
  lapsed: boolean
  retyping: boolean
}

export type Closed = 'draft' | 'closed' | 'over' | null

export interface EventSummary {
  id: number
  slug: string
  title: string
  startsAt: string
  closed: Closed
  blocked: boolean
  confirmed: number
  toCheck: number
  collectedPaise: number
}

export interface OwnTicket {
  id: number
  name: string
  pricePaise: number
  seats: number | null
  taken: number
  confirmed: number
  archived: boolean
}

export interface OwnEvent {
  id: number
  slug: string
  title: string
  description: string
  venue: string
  startsAt: string
  closesAt: string | null
  payeeName: string
  upiId: string
  upiIsBusiness: boolean
  upiChangedAt: string | null
  earlierUpi: { upiId: string; until: string }[]
  contact: string
  questions: Question[]
  status: EventStatus
  closed: Closed
  blocked: boolean
  gateToken: string
  poster: string | null
  tickets: OwnTicket[]
  pass: 'none' | 'waiting' | 'claimed' | 'verified'
  refusedPass: string | null
  paidConfirmed: number
  deleteOn: string
  lastCheck: { at: string; coveredTo: string | null; paymentsRead: number } | null
}

export interface Registration {
  id: number
  code: string
  token: string
  name: string
  email: string
  phone: string
  ticketId: number
  quantity: number
  amountPaise: number
  answers: Record<string, string>
  payerName: string
  state: State
  problem: Problem | null
  problemAt: string | null
  refs: string[]
  claimedAt: string | null
  confirmedAt: string | null
  confirmedHow: ConfirmedHow | null
  confirmedRefs: string[]
  paidPaise: number | null
  paidOn: string | null
  entered: number
  enteredAt: string | null
  createdAt: string
  mail: 'queued' | 'sent' | 'failed' | null
}

export interface RegistrationList {
  registrations: Registration[]
  usedElsewhere: { id: number; ref: string; paise: number; where: string }[]
}

export interface ConfirmItem {
  id: number
  payments: { refs: string[]; paise: number }[]
  paidPaise: number | null
  paidOn: string | null
}

export interface ConfirmResult {
  confirmed: number[]
  waiting: number
  taken: { id: number; where: string[] }[]
  full: { id: number; ticket: string }[]
  mailed: number
}

export interface GateEvent {
  title: string
  startsAt: string
  venue: string
  entered: number
  expected: number
}

export interface GatePerson {
  id: number
  name: string
  ticket: string
  code: string
  quantity: number
  entered: number
  enteredAt: string | null
  state: State
}

export type GateScan =
  | { result: 'in' | 'already' | 'group' | 'unpaid' | 'cancelled'; person: GatePerson }
  | { result: 'unknown' | 'other-event'; person: null }

export interface PassInfo {
  pricePaise: number
  upiId: string
  payeeName: string
  note: string
}

export interface OperatorPurchase {
  id: number
  organiser: string
  email: string
  eventTitle: string
  ref: string
  payerName: string
  amountPaise: number
  state: 'claimed' | 'verified' | 'rejected'
  createdAt: string
}

export interface OperatorReport {
  id: number
  eventId: number | null
  title: string
  slug: string | null
  organiser: string
  email: string
  reason: string
  contact: string
  upiIds: string
  createdAt: string
  blocked: boolean
  accountBlocked: boolean
}
