import { useRef, useState, type ReactNode } from 'react'
import { indiaDay, shortDate } from '../../shared/dates.ts'
import { FileProblem, readStatement } from '../../shared/engine/files.ts'
import { doubtful, type Claim, type Outcome, type Result, type Verdict } from '../../shared/engine/match.ts'
import { rupees } from '../../shared/engine/money.ts'
import { groupDigits } from '../../shared/engine/refs.ts'
import { longestGap, mergeStatements, type Row, type Statement } from '../../shared/engine/statement.ts'
import { explain, LABELS, VERDICTS } from '../../shared/engine/words.ts'
import { readers } from './readers.ts'
import { Stamp } from './stamp.tsx'
import { Chip } from './ui.tsx'

export function DropZone({ label, hint, accept, compact, onFiles }: { label: string; hint: string; accept: string; compact?: boolean; onFiles: (files: File[]) => void }) {
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  return (
    <label
      className={`drop${over ? ' over' : ''}${compact ? ' compact' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        onFiles([...e.dataTransfer.files])
      }}
    >
      <input
        ref={input}
        type="file"
        multiple
        accept={accept}
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
      <strong>{label}</strong>
      {!compact && <span>{hint}</span>}
    </label>
  )
}

interface Item {
  id: number
  name: string
  data: Uint8Array
  state: 'reading' | 'password' | 'done' | 'failed'
  message: string
  statement: Statement | null
}

let nextId = 1

export function StatementInput({ onChange }: { onChange: (statement: Statement | null) => void }) {
  const [items, setItems] = useState<Item[]>([])
  const latest = useRef<Item[]>([])

  const update = (next: Item[]) => {
    latest.current = next
    setItems(next)
    const done = next.flatMap((item) => (item.statement ? [item.statement] : []))
    onChange(done.length ? mergeStatements(done) : null)
  }
  const patch = (id: number, change: Partial<Item>) => update(latest.current.map((item) => (item.id === id ? { ...item, ...change } : item)))

  const read = async (item: Item, password?: string) => {
    try {
      const statement = await readStatement(item.data, readers, indiaDay(), password)
      patch(item.id, { state: 'done', message: '', statement })
    } catch (error) {
      const locked = error instanceof FileProblem && (error.kind === 'password' || error.kind === 'wrong-password')
      const message = error instanceof FileProblem ? error.message : 'This file could not be read. Try another format, such as Excel or CSV.'
      if (!(error instanceof FileProblem)) console.error(error)
      patch(item.id, { state: locked ? 'password' : 'failed', message, statement: null })
    }
  }

  const add = async (files: { name: string; data: Uint8Array }[]) => {
    const added = files.map((file): Item => ({ id: nextId++, ...file, state: 'reading', message: '', statement: null }))
    update([...latest.current, ...added])
    for (const item of added) await read(item)
  }

  const gap = longestGap(items.flatMap((item) => (item.statement ? [item.statement] : [])))
  return (
    <div className="statement">
      <DropZone
        label={items.length ? 'Add another statement' : 'Choose your bank statement'}
        compact={items.length > 0}
        hint="PDF, Excel or CSV. You can also drop it here."
        accept=".pdf,.xls,.xlsx,.csv,.txt,.tsv,application/pdf"
        onFiles={async (files) => add(await Promise.all(files.map(async (file) => ({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) }))))}
      />
      <p className="private">
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5 9V6.5a5 5 0 0 1 10 0V9m-11 0h12v8H4z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>
        The file is read on this device. It is not uploaded.
      </p>
      <ul className="files">
        {items.map((item) => (
          <li key={item.id}>
            <div className="file-head">
              <strong>{item.name}</strong>
              <button type="button" className="link" onClick={() => update(latest.current.filter((one) => one.id !== item.id))}>Remove<span className="hidden"> {item.name}</span></button>
            </div>
            {item.state === 'reading' && <p role="status">Reading…</p>}
            {item.state === 'failed' && <p className="error" role="alert">{item.message}</p>}
            {item.state === 'password' && <Unlock message={item.message} onSubmit={(password) => read(item, password)} />}
            {item.statement && <StatementFacts statement={item.statement} />}
          </li>
        ))}
      </ul>
      {gap && <p className="warning">There is nothing from {shortDate(gap.from)} to {shortDate(gap.to)}. If a statement for these days is missing, add it too.</p>}
      <Paste onAdd={(text) => add([{ name: 'Pasted lines', data: new TextEncoder().encode(text) }])} />
    </div>
  )
}

function Unlock({ message, onSubmit }: { message: string; onSubmit: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="unlock"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        await onSubmit(password)
        setBusy(false)
      }}
    >
      <p role="alert">{message}</p>
      <div className="inline">
        <input type="password" autoComplete="off" aria-label="Statement password" placeholder="Statement password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        <button className="button primary" disabled={busy}>{busy ? 'Opening…' : 'Open'}</button>
      </div>
      <small>The password stays on this device too.</small>
    </form>
  )
}

function Paste({ onAdd }: { onAdd: (text: string) => void }) {
  const [text, setText] = useState('')
  return (
    <details className="paste">
      <summary>No file? Paste the lines instead</summary>
      <textarea aria-label="Statement lines" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Copy the rows from net banking and paste them here" />
      <button
        type="button"
        className="button"
        disabled={!text.trim()}
        onClick={() => {
          onAdd(text)
          setText('')
        }}
      >
        Read these lines
      </button>
    </details>
  )
}

function StatementFacts({ statement }: { statement: Statement }) {
  const credits = statement.rows.filter((row) => row.side !== 'debit')
  const total = credits.reduce((sum, row) => sum + row.paise, 0)
  const withRefs = credits.filter((row) => row.refs.length).length
  const { checked, ok } = statement.balance
  const warnings = [
    statement.unsure ? 'The lines of this PDF can be read in two ways, so a number may belong to the payment above or below. Use the Excel or CSV version, or compare each person before you confirm.' : '',
    statement.unread ? `${statement.unread} ${statement.unread === 1 ? 'line' : 'lines'} could not be read, so someone who paid may look missing.` : '',
    checked >= 5 && ok < checked * 0.9 ? 'The running balance does not add up everywhere, so some amounts may be wrong. Try the Excel or CSV version of this statement.' : '',
    !statement.sidesKnown ? 'This file does not say which payments came in and which went out. Payments you sent may look like payments you received.' : '',
    credits.length >= 5 && withRefs < credits.length * 0.2 ? 'Most lines have no 12-digit number. Download the detailed statement instead of the short one.' : '',
  ].filter(Boolean)
  return (
    <>
      <p>
        {credits.length} {credits.length === 1 ? 'payment' : 'payments'} received, {rupees(total)} in total
        {statement.from && statement.coveredTo ? `, ${shortDate(statement.from)} to ${shortDate(statement.coveredTo)}` : ''}.
      </p>
      {warnings.map((warning) => <p key={warning} className="warning">{warning}</p>)}
    </>
  )
}

export interface PersonClaim extends Claim {
  typed?: string
}

const statementNeeded = (n: number, list: Result[]) => {
  const only = (outside: Result['outside']) => list.every((result) => result.outside === outside)
  if (only('after')) return `${n} waiting for a newer statement`
  return `${n} ${n === 1 ? 'needs' : 'need'} ${only('before') ? 'an older' : 'another'} statement`
}

const TITLES: Record<Verdict, (n: number, list: Result[]) => string> = {
  paid: (n) => `${n} paid`,
  likely: (n) => `${n} probably paid`,
  unread: (n) => `${n} in a line that could not be read`,
  reused: (n) => `${n} gave a number that was used twice`,
  short: (n) => `${n} paid less`,
  missing: (n) => `${n} not in the statement`,
  noref: (n) => `${n} without a usable number`,
  outside: statementNeeded,
}

interface ResultsProps<C extends PersonClaim> {
  claims: C[]
  outcome: Outcome
  statement: Statement
  shown?: (claim: C, result: Result) => boolean
  counted?: (claim: C, result: Result) => boolean
  about?: (claim: C) => ReactNode
  groupAction?: (verdict: Verdict, list: { claim: C; result: Result }[]) => ReactNode
  rowAction?: (verdict: Verdict, claim: C, result: Result) => ReactNode
  prices: number[]
}

export function Results<C extends PersonClaim>({ claims, outcome, statement, shown = () => true, counted = () => true, about, groupAction, rowAction, prices }: ResultsProps<C>) {
  const byId = new Map(claims.map((claim) => [claim.id, claim]))
  const nameOf = (id: string) => byId.get(id)?.name ?? 'someone else'
  const list = outcome.results.map((result) => ({ claim: byId.get(result.id)!, result })).filter(({ claim, result }) => shown(claim, result))
  const groups = VERDICTS.map((verdict) => {
    const members = list.filter(({ result }) => result.verdict === verdict)
    return { verdict, list: [...members.filter(({ result }) => doubtful(result)), ...members.filter(({ result }) => !doubtful(result))] }
  }).filter((group) => group.list.length)
  const paid = groups.find((group) => group.verdict === 'paid')
  const settled = claims.filter((claim) => claim.settled).length
  const total = list.filter(({ claim, result }) => counted(claim, result)).length
  const doubts = paid?.list.filter(({ result }) => doubtful(result)).length ?? 0
  const missing = list.filter(({ result }) => result.verdict === 'missing').length
  const nothingFits = missing >= 3 && !list.some(({ result }) => ['paid', 'likely', 'reused', 'short'].includes(result.verdict))

  return (
    <section className="results" aria-label="Result">
      <div className="verdict">
        <div>
          <h2>{paid ? `${paid.list.length} of ${total} really paid` : list.length ? (settled ? `${list.length} left to look at` : 'No exact match yet') : 'Nothing left to check'}</h2>
          <p>
            {paid && `${rupees(paid.list.reduce((sum, { result }) => sum + result.due, 0))} found in your statement. `}
            {settled > 0 && `${settled} ${settled === 1 ? 'person is' : 'people are'} already confirmed.`}
          </p>
        </div>
        {(paid || (settled > 0 && !list.length)) && <Stamp under="पक्का" land size={170} />}
      </div>
      {nothingFits && (
        <p className="notice bad" role="alert">
          <strong>None of these numbers is in this statement.</strong> Before you ask anybody to correct something, check that this is the account that got the fees, and that it covers the right days.
        </p>
      )}
      {groups.map(({ verdict, list }) => (
        <section key={verdict} className={`group ${LABELS[verdict].tone}`} aria-label={LABELS[verdict].label}>
          <header>
            <h3>{TITLES[verdict](list.length, list.map(({ result }) => result))}</h3>
            {groupAction?.(verdict, list)}
          </header>
          {verdict === 'paid' && outcome.manyNames && (
            <p className="notice">Many names in this statement do not fit the people who registered, so single ones are not marked. Compare the names yourself before you confirm.</p>
          )}
          {verdict === 'paid' && doubts > 0 && (
            <p className="quiet">{doubts === 1 ? '1 payment needs a second look, because the name or the date does not fit. It is' : `${doubts} payments need a second look, because the name or the date does not fit. They are`} first in the list. Often a parent or friend paid, but the number can also belong to another payment.</p>
          )}
          <Rows>
            {list.map(({ claim, result }) => (
              <li key={claim.id}>
                <div className="who">
                  <strong>{claim.name}</strong>
                  <span>{rupees(claim.due)}</span>
                  {about?.(claim)}
                </div>
                <p>{explain(claim, result, statement, nameOf)}</p>
                {rowAction && <div className="acts">{rowAction(verdict, claim, result)}</div>}
              </li>
            ))}
          </Rows>
        </section>
      ))}
      <Unclaimed rows={outcome.unclaimed.map((id) => statement.rows[id]!)} prices={prices} />
    </section>
  )
}

function Rows({ children }: { children: ReactNode[] }) {
  const [all, setAll] = useState(false)
  const few = 8
  return (
    <>
      <ul className="rows">{all ? children : children.slice(0, few)}</ul>
      {children.length > few && <button type="button" className="link more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${children.length}`}</button>}
    </>
  )
}

function Unclaimed({ rows, prices }: { rows: Row[]; prices: number[] }) {
  const [others, setOthers] = useState(false)
  const fee = (row: Row) => prices.some((price) => price > 0 && row.paise % price === 0 && row.paise / price <= 10)
  const fees = rows.filter(fee)
  const list = others ? rows : fees
  if (!rows.length) return null
  return (
    <section className="group plain" aria-label="Payments nobody claimed">
      <header>
        <h3>{fees.length ? `${fees.length} ${fees.length === 1 ? 'payment' : 'payments'} nobody claimed` : 'No unclaimed fees'}</h3>
      </header>
      <p className="quiet">
        {fees.length ? 'These amounts fit your price, but nobody gave their number. Someone may have paid and forgotten to finish.' : 'Every payment that fits your price belongs to someone on the list.'}
      </p>
      {list.length > 0 && (
        <Rows>
          {list.map((row) => (
            <li key={row.id}>
              <div className="who">
                <strong>{row.payer || 'Unknown payer'}</strong>
                <span>{rupees(row.paise)}</span>
              </div>
              <p>{[row.date && shortDate(row.date), row.refs[0] && groupDigits(row.refs[0])].filter(Boolean).join(', ')}</p>
            </li>
          ))}
        </Rows>
      )}
      {rows.length > fees.length && (
        <button type="button" className="link more" onClick={() => setOthers(!others)}>{others ? 'Hide other payments' : `Show ${rows.length - fees.length} other payments you received`}</button>
      )}
    </section>
  )
}

export const VerdictChip = ({ verdict }: { verdict: Verdict }) => <Chip tone={LABELS[verdict].tone}>{LABELS[verdict].label}</Chip>
