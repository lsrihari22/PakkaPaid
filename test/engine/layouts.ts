import { dash, dayMonth, money, monthFirst, named, narration, shortYear, slash, type Payment } from './bank.ts'
import { linesPdf, tablePdf, type Look } from './pdf.ts'

const out = (p: Payment) => (p.side === 'debit' ? money(p.paise) : '')
const inn = (p: Payment) => (p.side === 'credit' ? money(p.paise) : '')
const received = (p: Payment) => p.side === 'credit'

const HDFC: Look = {
  size: 7,
  before: ['HDFC BANK LTD', 'MR ORGANISER NAME', 'Account No : 50100012345678', 'Statement of account', 'From : 01/12/2026 To : 30/12/2026'],
  columns: [
    { title: 'Date', width: 42 },
    { title: 'Narration', width: 190, titleAlign: 'center' },
    { title: 'Chq./Ref.No.', width: 80 },
    { title: 'Value Dt', width: 42 },
    { title: 'Withdrawal Amt.', width: 60, align: 'right' },
    { title: 'Deposit Amt.', width: 60, align: 'right' },
    { title: 'Closing Balance', width: 62, align: 'right' },
  ],
  after: ['STATEMENT SUMMARY :-', 'Opening Balance   Dr Count   Cr Count   Debits   Credits   Closing Bal', 'Generated On: 31-DEC-2026 10:00'],
  footer: 'This is a computer generated statement and does not require signature.',
}

const hdfcRows = (list: Payment[]) =>
  list.map((p) => [shortYear(p.date), narration.hdfc(p), p.ref.padStart(16, '0'), shortYear(p.date), out(p), inn(p), money(p.balance)])

export const hdfc = (list: Payment[], change: Partial<Look> = {}) => tablePdf(hdfcRows(list), { ...HDFC, ...change })

const sbi = (list: Payment[]) =>
  tablePdf(
    list.map((p) => [named(p.date), named(p.date), `${narration.sbi(p)} AT 04897 PBB CAMPUS`, '', out(p), inn(p), money(p.balance)]),
    {
      size: 8,
      before: ['Account Name : Mr ORGANISER', 'Account Number : 00000012345678901', 'Account Statement from 1 Dec 2026 to 30 Dec 2026'],
      columns: [
        { title: 'Txn Date', width: 34 },
        { title: ['Value', 'Date'], width: 34 },
        { title: 'Description', width: 110 },
        { title: ['Ref No./Cheque', 'No.'], width: 90 },
        { title: 'Debit', width: 75, align: 'right' },
        { title: 'Credit', width: 75, align: 'right' },
        { title: 'Balance', width: 80, align: 'right' },
      ],
      after: ['Please do not share your ATM, Debit/Credit card number, PIN and OTP with anyone'],
    },
  )

const icici = (list: Payment[]) =>
  tablePdf(
    list.map((p, i) => [
      String(i + 1), slash(p.date), slash(p.date), '-', narration.icici(p),
      received(p) ? '0.00' : money(p.paise), received(p) ? money(p.paise) : '0.00', money(p.balance),
    ]),
    {
      size: 7,
      valign: 'middle',
      gap: 8,
      before: ['DETAILED STATEMENT', 'Transaction Period : From 01/12/2026 To 30/12/2026', 'Transactions List -ORGANISER (INR) - 000405012345'],
      columns: [
        { title: ['S', 'No.'], width: 24 },
        { title: ['Value', 'Date'], width: 52 },
        { title: ['Transaction', 'Date'], width: 52 },
        { title: ['Cheque', 'Number'], width: 44 },
        { title: 'Transaction Remarks', width: 150 },
        { title: ['Withdrawal', 'Amount', '(INR )'], width: 60, align: 'right' },
        { title: ['Deposit', 'Amount', '(INR )'], width: 60, align: 'right' },
        { title: ['Balance', '(INR )'], width: 70, align: 'right' },
      ],
    },
  )

const axis = (gap: number) => (list: Payment[]) =>
  tablePdf(
    list.map((p) => [dash(p.date), '', narration.axis(p), out(p), inn(p), money(p.balance), '248']),
    {
      size: 7,
      valign: 'bottom',
      gap,
      before: ['ORGANISER', 'Statement of Axis Account No :912010056789012 for the period (From : 01-12-2026 To : 30-12-2026)'],
      columns: [
        { title: 'Tran Date', width: 55 },
        { title: 'Chq No', width: 45 },
        { title: 'Particulars', width: 150 },
        { title: 'Debit', width: 70, align: 'right' },
        { title: 'Credit', width: 70, align: 'right' },
        { title: 'Balance', width: 80, align: 'right' },
        { title: 'Init. Br', width: 40, align: 'right' },
      ],
      after: ['TRANSACTION TOTAL   1,000.00   2,000.00', 'CLOSING BALANCE   5,000.00'],
    },
  )

const kotak = (list: Payment[]) =>
  tablePdf(
    list.map((p) => [dash(p.date), narration.kotak(p), `UPI-${p.ref}`, `${money(p.paise)}(${received(p) ? 'Cr' : 'Dr'})`, `${money(p.balance)}(Cr)`]),
    {
      before: ['Period : 01-12-2026 To 30-12-2026'],
      columns: [
        { title: 'Date', width: 60 },
        { title: 'Narration', width: 190 },
        { title: 'Chq/Ref No', width: 100 },
        { title: 'Withdrawal (Dr)/ Deposit (Cr)', width: 100, align: 'right', titleAlign: 'left', noWrap: true },
        { title: 'Balance', width: 85, align: 'right' },
      ],
    },
  )

const pnb = (list: Payment[]) =>
  tablePdf(
    list.toReversed().map((p) => [slash(p.date), '', money(p.paise), received(p) ? 'CR' : 'DR', money(p.balance), narration.pnb(p)]),
    {
      before: ['Statement Period : 01/12/2026 to 30/12/2026'],
      columns: [
        { title: 'Txn Date', width: 60 },
        { title: 'Instrument ID', width: 60 },
        { title: 'Amount(INR)', width: 70, align: 'right' },
        { title: 'Type', width: 35 },
        { title: 'Balance', width: 80, align: 'right' },
        { title: 'Remarks', width: 230 },
      ],
    },
  )

const googlePay = (list: Payment[]) =>
  tablePdf(
    list.map((p) => [
      `${named(p.date).replace(/ (\d{4})$/, ', $1')}\n10:22 AM`,
      received(p)
        ? `Received from ${p.name}\nUPI Transaction ID: ${p.ref}\nPaid to State Bank of India 1234`
        : `Paid to ${p.name}\nUPI Transaction ID: ${p.ref}\nPaid by State Bank of India 1234`,
      `Rs.${money(p.paise).replace(/\.00$/, '')}`,
    ]),
    {
      breakWords: false,
      before: ['Transaction statement', 'Transaction statement period', '01 December 2026 - 30 December 2026'],
      columns: [
        { title: 'Date & time', width: 120 },
        { title: 'Transaction details', width: 280 },
        { title: 'Amount', width: 100, align: 'right' },
      ],
      gap: 14,
    },
  )

const phonePe = (list: Payment[]) =>
  tablePdf(
    list.toReversed().map((p) => [
      `${monthFirst(p.date)}\n10:22 am`,
      `${received(p) ? 'Received from' : 'Paid to'} ${p.name}\nTransaction ID T26122610221198765432${p.ref.slice(0, 2)}\nUTR No. ${p.ref}\n${received(p) ? 'Credited to' : 'Paid by'} XXXXXX1234`,
      received(p) ? 'CREDIT' : 'DEBIT',
      `INR ${money(p.paise)}`,
    ]),
    {
      breakWords: false,
      before: ['Transaction Statement for +919876543210', 'Dec 01, 2026 - Dec 30, 2026'],
      columns: [
        { title: 'Date', width: 100 },
        { title: 'Transaction Details', width: 260 },
        { title: 'Type', width: 60 },
        { title: 'Amount', width: 90, align: 'right' },
      ],
      gap: 10,
    },
  )

const paytm = (list: Payment[]) =>
  tablePdf(
    list.map((p) => [
      `${dayMonth(p.date)}\n10:22 AM`,
      `${received(p) ? 'Received from' : 'Paid to'} ${p.name}\nUPI ID: ${p.upiId}\nUPI Ref No: ${p.ref}`,
      'State Bank Of India - 34',
      `${received(p) ? '+' : '-'} Rs.${money(p.paise)}`,
    ]),
    {
      breakWords: false,
      before: ['Paytm Statement for', "1 DEC'26 - 30 DEC'26"],
      columns: [
        { title: 'Date & Time', width: 80 },
        { title: 'Transaction Details', width: 230 },
        { title: 'Your Account', width: 120 },
        { title: 'Amount', width: 90, align: 'right' },
      ],
      gap: 10,
    },
  )

const textLine = (cells: [string, number, boolean?][]) =>
  cells.map(([text, width, right]) => (right ? text.padStart(width) : text.padEnd(width))).join('  ')

const plainText = (list: Payment[]) =>
  linesPdf([
    'SREE CO-OPERATIVE BANK LTD', 'STATEMENT OF ACCOUNT FROM 01/12/2026 TO 30/12/2026', '',
    textLine([['DATE', 10], ['PARTICULARS', 60], ['WITHDRAWALS', 14, true], ['DEPOSITS', 14, true], ['BALANCE', 16, true]]),
    '-'.repeat(122),
    ...list.map((p) =>
      textLine([[slash(p.date), 10], [narration.axis(p).slice(0, 58), 60], [out(p), 14, true], [inn(p), 14, true], [money(p.balance), 16, true]]),
    ),
    '-'.repeat(122),
  ])

export interface PdfLayout {
  name: string
  make: (list: Payment[]) => Promise<Uint8Array>
  newestFirst?: boolean
  noBalance?: boolean
  payer?: 'full' | 'start'
}

export const PDF_LAYOUTS: PdfLayout[] = [
  { name: 'HDFC: description wraps below, reference padded with zeros', make: (list) => hdfc(list), payer: 'full' },
  { name: 'HDFC without space between rows, headings on the first page only', make: (list) => hdfc(list, { gap: 0, repeatHeader: false, footer: undefined }), payer: 'full' },
  { name: 'HDFC: a description that continues on the next page', make: (list) => hdfc(list, { splitRows: true }), payer: 'full' },
  { name: 'HDFC: continues on the next page, without space between rows', make: (list) => hdfc(list, { splitRows: true, gap: 0 }), payer: 'full' },
  { name: 'SBI: year on its own line, reference broken across lines', make: sbi, payer: 'start' },
  { name: 'ICICI: everything centred on the row, headings on three lines', make: icici, payer: 'start' },
  { name: 'Axis: description above the date', make: axis(6), payer: 'full' },
  { name: 'Axis without space between rows', make: axis(0), payer: 'full' },
  { name: 'Kotak: one money column with (Cr) and (Dr)', make: kotak, payer: 'full' },
  { name: 'PNB: amount and type in separate columns, newest first', make: pnb, newestFirst: true, payer: 'full' },
  { name: 'Google Pay statement', make: googlePay, noBalance: true, payer: 'full' },
  { name: 'PhonePe statement with its own ID above the bank reference', make: phonePe, newestFirst: true, noBalance: true, payer: 'full' },
  { name: 'Paytm statement: dates without a year, signs on amounts', make: paytm, noBalance: true, payer: 'full' },
  { name: 'plain text statement, one string per line', make: plainText },
]

const CASH = ['CASH DEPOSIT SELF', 'ATM WDL 0021 MAIN ROAD DHARWAD KARNATAKA BRANCH CASH POINT NEAR BUS STAND', 'NEFT CR-HDFC0000001-ACME EVENTS PRIVATE LIMITED-SPONSOR SHARE FOR THE FEST', 'INTEREST CREDIT', 'ACH D- INSURANCE COMPANY OF INDIA-88812345']

interface Placement {
  name: string
  look: Look
  row: (p: Payment, i: number) => string[]
}

const PLACEMENTS: Placement[] = [
  {
    name: 'number at the end of a long description',
    row: (p) => [dash(p.date), `UPI/P2A/${p.name}/${p.upiId}/${p.note}/State Bank Of India/${p.ref}`, out(p), inn(p), money(p.balance)],
    look: {
      size: 7, before: ['Statement for the period 01-12-2026 to 30-12-2026'],
      columns: [{ title: 'Date', width: 60 }, { title: 'Particulars', width: 100 }, { title: 'Debit', width: 70, align: 'right' }, { title: 'Credit', width: 70, align: 'right' }, { title: 'Balance', width: 80, align: 'right' }],
    },
  },
  {
    name: 'name on its own line, one signed amount',
    row: (p) => [monthFirst(p.date), `${p.name}\nUPI/${p.ref}`, `${received(p) ? '+' : '-'} Rs.${money(p.paise)}`, `Rs.${money(p.balance)}`],
    look: {
      size: 9, before: ['Account statement', 'Dec 01, 2026 to Dec 30, 2026'],
      columns: [{ title: 'Date', width: 90 }, { title: 'Transaction', width: 220 }, { title: 'Amount', width: 90, align: 'right' }, { title: 'Closing balance', width: 100, align: 'right' }],
    },
  },
  {
    name: 'number in its own column, time under the date',
    row: (p, i) => [String(i + 1), `${named(p.date)}\n10:22 AM`, `UPI/${p.name}/${p.note}/${p.upiId}`, `UPI-${p.ref}`, out(p), inn(p), money(p.balance)],
    look: {
      size: 8, before: ['01 Dec 2026 - 30 Dec 2026'],
      columns: [
        { title: '#', width: 20 }, { title: 'Date', width: 62 }, { title: 'Description', width: 120 }, { title: 'Chq/Ref. No.', width: 90 },
        { title: 'Withdrawal (Dr.)', width: 70, align: 'right' }, { title: 'Deposit (Cr.)', width: 66, align: 'right' }, { title: 'Balance', width: 70, align: 'right' },
      ],
    },
  },
]

export const PLACED_LAYOUTS = PLACEMENTS.flatMap(({ name, look, row }) =>
  (['top', 'middle', 'bottom'] as const).flatMap((valign) =>
    [0, 6].map((gap) => ({
      name: `${name}, ${valign}, gap ${gap}`,
      make: (list: Payment[], withoutNumber: (i: number) => boolean) =>
        tablePdf(list.map((p, i) => {
          const cells = row(p, i)
          if (!withoutNumber(i)) return cells
          const long = cells.reduce((best, cell, at) => (cell.length > cells[best]!.length ? at : best), 0)
          return cells.map((cell, at) => (at === long ? CASH[i % CASH.length]! : cell.replace(/^UPI-\d{12}$/, '')))
        }), { ...look, valign, gap }),
    })),
  ),
)
