import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { indiaDay } from '../../../shared/dates.ts'
import { readForm, toClaims } from '../../../shared/engine/claims.ts'
import { parseCsv } from '../../../shared/engine/csv.ts'
import { match, type Result } from '../../../shared/engine/match.ts'
import { rupees } from '../../../shared/engine/money.ts'
import { groupDigits } from '../../../shared/engine/refs.ts'
import { readGrid } from '../../../shared/engine/statement.ts'
import { VerdictChip } from '../check.tsx'
import { Qr } from '../qr.tsx'
import { sample } from '../sample.ts'
import { Stamp } from '../stamp.tsx'
import { Footer, Shell, useApp, useTitle } from '../ui.tsx'

function useDemo() {
  return useMemo(() => {
    const today = indiaDay()
    const files = sample(today)
    const sheet = readForm(parseCsv(files.form), today)
    const { claims } = toClaims(sheet, sheet.guess, null, today)
    const statement = readGrid(parseCsv(files.statement), today)
    const { results } = match(claims, statement, [], today)
    const byId = new Map(results.map((result) => [result.id, result]))
    return claims.filter((claim) => files.main.includes(claim.name)).map((claim) => ({ claim, result: byId.get(claim.id)! }))
  }, [])
}

const brief = (result: Result, partner: string) => {
  switch (result.verdict) {
    case 'paid':
      return `${rupees(result.paid)} arrived`
    case 'reused':
      return `Same number as ${partner}`
    case 'likely':
      return 'Two digits swapped'
    case 'short':
      return `Only ${rupees(result.paid)} arrived`
    default:
      return 'Never arrived'
  }
}

function Demo() {
  const rows = useDemo()
  const [step, setStep] = useState(0)
  const [run, setRun] = useState(0)
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setStep(rows.length)
      return
    }
    setStep(0)
    const timers = rows.map((_, i) => setTimeout(() => setStep(i + 1), 900 + i * 420))
    return () => timers.forEach(clearTimeout)
  }, [rows, run])
  const names = new Map(rows.map(({ claim }) => [claim.id, claim.name]))
  return (
    <div className="ledger" aria-label="Example with made-up people">
      <div className="ledger-head">
        <span>What people told you</span>
        <span>What your bank says</span>
      </div>
      <ul>
        {rows.map(({ claim, result }, i) => (
          <li key={claim.id} className={i < step ? 'checked' : ''}>
            <div>
              <strong>{claim.name}</strong>
              <span className="number">{groupDigits(claim.refs[0]!)}</span>
            </div>
            <div className="says">
              {i < step && (
                <>
                  {result.verdict === 'paid' ? <Stamp size={92} land /> : <VerdictChip verdict={result.verdict} />}
                  <span>{brief(result, names.get(result.sharedWith[0]!) ?? '')}</span>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      <button type="button" className="link" onClick={() => setRun(run + 1)}>Check again</button>
    </div>
  )
}

const FAQ: [string, string][] = [
  ['Is my bank statement uploaded?', 'No. Your browser reads the file on your own device. For each person you confirm, the payment number, amount and date are saved. We also keep the last date in the statement and how many payments it has.'],
  ['Does the money go through PakkaPaid?', 'No. People pay straight to your UPI ID, so there is no commission and no waiting for a payout.'],
  ['Which statements can it read?', 'PDF (also with a password), Excel and CSV. It is built for the layouts of HDFC, SBI, ICICI, Axis, Kotak, PNB, Canara, Google Pay, PhonePe and Paytm. If lines cannot be read, the page tells you instead of guessing.'],
  ['What if someone typed the number wrong?', 'If a payment of the same amount is one or two digits away, you see both numbers and decide. Nothing uncertain is confirmed without your click.'],
  ['Can I use a personal UPI ID?', 'Yes, for small events. Some UPI apps refuse larger payments from a saved QR picture, and banks can limit accounts that receive many payments. For a big event, use a business or institution account.'],
  ['Why not ask for a screenshot?', 'Screenshots are easy to edit and easy to forward to friends. The number in your bank statement is the only proof that money arrived.'],
]

export function Landing() {
  const { info } = useApp()
  useTitle('')
  return (
    <Shell wide>
      <section className="hero">
        <div className="hero-in">
          <div className="hero-text">
            <h1>Know who really paid.</h1>
            <p>
              People pay the fee to your own UPI ID and type the payment number. You drop in your bank statement. PakkaPaid shows whose money
              actually arrived, and gives those people a ticket.
            </p>
            <div className="actions">
              <Link to={info.me ? '/app/new' : '/signup'} className="button ink">Create an event</Link>
              <Link to="/check" className="button outline">Check a Google Form</Link>
            </div>
            <p className="small">No commission. No screenshots. Your statement never leaves your device.</p>
          </div>
          <Demo />
        </div>
      </section>

      <section className="steps">
        <h2>From “sent, please check” to the gate</h2>
        <ol>
          <li>
            <div className="scene phone" aria-hidden="true">
              <span className="scene-title">Robowars</span>
              <Qr text="upi://pay?pa=example@upi&pn=Example&am=500.00&cu=INR&tn=PP7K3QXA" label="" />
              <span className="scene-line">₹500 to Asha Rao</span>
              <span className="scene-input">6351 0944 7183</span>
            </div>
            <h3>Share one link</h3>
            <p>People register, pay by UPI and type the 12-digit number from their app. The page shows them where to find it.</p>
          </li>
          <li>
            <div className="scene file" aria-hidden="true">
              <span className="sheet"><b>statement.pdf</b><i /><i /><i /><i /><i /></span>
              <Stamp size={128} />
            </div>
            <h3>Drop in your statement</h3>
            <p>Everyone is sorted in seconds: paid, paid less, same number twice, likely typo, or not there at all.</p>
          </li>
          <li>
            <div className="scene entry" aria-hidden="true">
              <span className="gate-in">In</span>
              <b>Meera Iyer</b>
              <span>Entry, 1 person</span>
            </div>
            <h3>Scan at the gate</h3>
            <p>Volunteers open a link and scan with their phone camera. Every ticket works once, also with several gates.</p>
          </li>
        </ol>
      </section>

      <section className="band">
        <div>
          <h2>Already collecting with a Google Form?</h2>
          <p>Download the answers, add your statement, and see who paid. It is free, needs no account, and both files stay on your device.</p>
        </div>
        <Link to="/check" className="button primary">Open the free checker</Link>
      </section>

      <section className="price">
        <h2>Price</h2>
        {info.freePaid === null ? (
          <p className="lead">Everything is free at the moment.</p>
        ) : (
          <div className="plans">
            <div>
              <h3>Free</h3>
              <p className="amount">₹0</p>
              <ul>
                <li>Free events of any size</li>
                <li>{info.freePaid} confirmed paid registrations per event</li>
                <li>The Google Form checker</li>
              </ul>
            </div>
            <div className="pass">
              <h3>Event pass</h3>
              <p className="amount">{rupees(info.passPaise)}</p>
              <ul>
                <li>One event, as many registrations as you like</li>
                <li>Pay once by UPI, no subscription</li>
                <li>Registration never stops while you decide</li>
              </ul>
            </div>
          </div>
        )}
      </section>

      <section className="faq">
        <h2>Questions</h2>
        {FAQ.map(([question, answer]) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </section>
      <Footer />
    </Shell>
  )
}
