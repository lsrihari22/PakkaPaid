import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { indiaDay } from '../../../shared/dates.ts'
import { readForm, toClaims, type FormColumns, type FormSheet } from '../../../shared/engine/claims.ts'
import { parseCsv, toCsv } from '../../../shared/engine/csv.ts'
import { FileProblem, readGrids } from '../../../shared/engine/files.ts'
import { match } from '../../../shared/engine/match.ts'
import { parseAmount, plainRupees } from '../../../shared/engine/money.ts'
import { readGrid, type Statement } from '../../../shared/engine/statement.ts'
import { explain, LABELS } from '../../../shared/engine/words.ts'
import { saveFile } from '../api.ts'
import { DropZone, Results, StatementInput } from '../check.tsx'
import { readers } from '../readers.ts'
import { sample } from '../sample.ts'
import { ErrorText, Field, Footer, Select, Shell, useApp, useTitle } from '../ui.tsx'

export function CheckForm() {
  const today = indiaDay()
  const { info } = useApp()
  const [sheet, setSheet] = useState<(FormSheet & { file: string }) | null>(null)
  const [columns, setColumns] = useState<FormColumns | null>(null)
  const [everyone, setEveryone] = useState('')
  const [prices, setPrices] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [statement, setStatement] = useState<Statement | null>(null)
  const [isSample, setIsSample] = useState(false)
  useTitle('Free payment checker for Google Forms')

  const open = (grid: string[][], file: string) => {
    const read = readForm(grid, today)
    if (!read.body.length) return setError('There are no answers in this file.')
    setError('')
    setSheet({ ...read, file })
    setColumns(read.guess)
    setPrices({})
  }

  const openFile = async ([file]: File[]) => {
    if (!file) return
    try {
      const grids = await readGrids(new Uint8Array(await file.arrayBuffer()), readers, today)
      setIsSample(false)
      open(grids.reduce((best, grid) => (grid.length > best.length ? grid : best)), file.name)
    } catch (e) {
      setError(e instanceof FileProblem ? e.message : 'This file could not be read. Download the answers as CSV and try again.')
    }
  }

  const trySample = () => {
    const files = sample(today)
    open(parseCsv(files.form), 'sample-answers.csv')
    setStatement(readGrid(parseCsv(files.statement), today))
    setIsSample(true)
  }

  const samePaise = parseAmount(everyone)?.paise ?? null
  const fixed = useMemo(() => Object.fromEntries(Object.entries(prices).map(([text, value]) => [text, parseAmount(value)?.paise ?? null])), [prices])
  const claims = useMemo(() => (sheet && columns ? toClaims(sheet, columns, samePaise, today, fixed) : null), [sheet, columns, samePaise, today, fixed])
  const ready = claims !== null && claims.claims.length > 0 && columns!.ref >= 0
  const outcome = useMemo(() => (ready && statement ? match(claims.claims, statement, [], today) : null), [ready, claims, statement, today])
  const dues = [...new Set(claims?.claims.map((claim) => claim.due) ?? [])]

  const download = () => {
    const byId = new Map(claims!.claims.map((claim) => [claim.id, claim]))
    const rows = outcome!.results.map((result) => {
      const claim = byId.get(result.id)!
      return [claim.name, claim.contact, claim.typed, claim.due / 100, LABELS[result.verdict].label, explain(claim, result, statement!, (id) => byId.get(id)?.name ?? 'someone else')]
    })
    saveFile('who-paid.csv', toCsv([['Name', 'Contact', 'Number they gave', 'Amount', 'Result', 'Why'], ...rows]), 'text/csv;charset=utf-8')
  }

  const choose = (key: keyof FormColumns, label: string, none?: string) => (
    <Select label={label} value={columns![key]} onChange={(e) => setColumns({ ...columns!, [key]: Number(e.target.value) })}>
      <option value={-1}>{none ?? 'Choose a column'}</option>
      {sheet!.titles.map((title, i) => <option key={i} value={i}>{title.slice(0, 60)}</option>)}
    </Select>
  )

  return (
    <Shell>
      <h1>Check who paid, from a Google Form</h1>
      <p className="lead">Add the answers from your form and your bank statement. You see whose money arrived. No account, and both files stay on this device.</p>
      {!sheet && <p><button type="button" className="button" onClick={trySample}>Try it with sample files</button></p>}
      {isSample && <p className="notice">These are made-up people and payments. <button type="button" className="link" onClick={() => location.reload()}>Start with my own files</button></p>}

      <section className="step">
        <h2>1. The answers</h2>
        {!sheet ? (
          <>
            <DropZone label="Choose the answers from your form" hint="CSV or Excel. In Google Forms: Responses, then the three dots, then Download responses." accept=".csv,.xls,.xlsx,.tsv,.txt" onFiles={openFile} />
            <ErrorText>{error}</ErrorText>
          </>
        ) : (
          <>
            <p><strong>{sheet.file}</strong>, {sheet.body.length} answers. {!isSample && <button type="button" className="link" onClick={() => setSheet(null)}>Choose another file</button>}</p>
            <div className="fields two">
              {choose('ref', 'Payment number')}
              {choose('name', 'Name')}
              {choose('amount', 'Amount', 'The same for everyone')}
              {columns!.amount < 0 && <Field label="Fee per person" inputMode="decimal" placeholder="500" value={everyone} onChange={(e) => setEveryone(e.target.value)} hint="In rupees" />}
            </div>
            {columns!.amount >= 0 && claims!.noAmount > 0 && <p className="warning">{claims!.noAmount} {claims!.noAmount === 1 ? 'answer has' : 'answers have'} no amount in this column and {claims!.noAmount === 1 ? 'is' : 'are'} left out.</p>}
            {claims!.unsure.length > 0 && (
              <>
                <p className="warning">Some answers contain more than one amount. Check what each one costs.</p>
                <div className="fields two">
                  {claims!.unsure.slice(0, 20).map(({ text, paise, count }) => (
                    <Field
                      key={text} label={`${text.slice(0, 80)}, ${count} ${count === 1 ? 'answer' : 'answers'}`} inputMode="decimal"
                      value={prices[text] ?? (paise ? plainRupees(paise).replace(/\.00$/, '') : '')} onChange={(e) => setPrices({ ...prices, [text]: e.target.value })}
                    />
                  ))}
                </div>
              </>
            )}
            {claims!.repeated > 0 && <p className="quiet">{claims!.repeated} repeated {claims!.repeated === 1 ? 'answer was' : 'answers were'} counted once.</p>}
          </>
        )}
      </section>

      {!isSample && (
        <section className="step">
          <h2>2. Your bank statement</h2>
          <StatementInput onChange={setStatement} />
        </section>
      )}

      {statement && sheet && !ready && <p className="notice" role="status">{columns!.ref < 0 ? 'Choose the column with the payment numbers.' : 'Type the fee per person to see the result.'}</p>}
      {outcome && (
        <>
          <Results claims={claims!.claims} outcome={outcome} statement={statement!} prices={dues} about={(claim) => claim.contact && <span className="quiet">{claim.contact}</span>} />
          <div className="actions">
            <button type="button" className="button primary" onClick={download}>Download the result (CSV)</button>
          </div>
          {!info.me && (
            <section className="band">
              <div>
                <h2>Next time, skip the form</h2>
                <p>With PakkaPaid people register and pay on one page, numbers of the wrong kind are refused at once, and everyone who paid gets a QR ticket.</p>
              </div>
              <Link to="/signup" className="button primary">Create an event</Link>
            </section>
          )}
        </>
      )}
      <Footer />
    </Shell>
  )
}
