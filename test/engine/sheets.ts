import * as xlsx from 'xlsx'
import { dash, money, named, narration, shortYear, slash, type Payment } from './bank.ts'

const received = (p: Payment) => p.side === 'credit'
const rupees = (p: Payment) => p.paise / 100
const encode = (text: string) => new TextEncoder().encode(text)

type Cells = (string | number | Date | null)[][]

function book(rows: Cells, type: 'biff8' | 'xlsx') {
  const sheet = xlsx.utils.aoa_to_sheet(rows, { cellDates: true, UTC: true } as never)
  const file = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(file, sheet, 'Statement')
  return new Uint8Array(xlsx.write(file, { bookType: type, type: 'array' }) as ArrayBuffer)
}

const csv = (rows: (string | number)[][], mark = ',') =>
  encode(rows.map((row) => row.map((cell) => (/[",\n]/.test(String(cell)) ? `"${String(cell).replaceAll('"', '""')}"` : cell)).join(mark)).join('\r\n'))

export interface SheetLayout {
  name: string
  make: (list: Payment[]) => Uint8Array
  creditsOnly?: boolean
  newestFirst?: boolean
  noBalance?: boolean
  period?: boolean
}

export const SHEET_LAYOUTS: SheetLayout[] = [
  {
    name: 'HDFC .xls with address lines, star rows and a summary',
    period: true,
    make: (list) =>
      book(
        [
          ['HDFC BANK Ltd.'], ['MR ORGANISER', null, null, null, 'Account Branch : DHARWAD'], ['Statement From : 01/12/2026 To : 30/12/2026'],
          ['********', '*********************', '*************', '********', '*************', '*************', '*************'],
          ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
          ['********', '*********************', '*************', '********', '*************', '*************', '*************'],
          ...list.map((p) => [
            shortYear(p.date), narration.hdfc(p), p.ref.padStart(16, '0'), shortYear(p.date),
            received(p) ? null : rupees(p), received(p) ? rupees(p) : null, p.balance / 100,
          ]),
          ['********', '*********************', '*************', '********', '*************', '*************', '*************'],
          ['STATEMENT SUMMARY  :-'], ['Opening Balance', null, 'Dr Count', 'Cr Count', 'Debits', 'Credits', 'Closing Bal'],
          [1000, null, 3, 4, 500, 900, 1400], ['Generated On: 31-Dec-2026 10:11:12'],
        ],
        'biff8',
      ),
  },
  {
    name: 'SBI tab-separated text with an .xls name',
    period: true,
    make: (list) =>
      encode(
        [
          'Account Name       :\tMr ORGANISER', 'Account Number     :\t_00000012345678901', 'Start Date         :\t1 Dec 2026', 'End Date           :\t30 Dec 2026', '',
          'Txn Date\tValue Date\tDescription\tRef No./Cheque No.\t        Debit\tCredit\tBalance\t',
          ...list.map((p) =>
            [named(p.date), named(p.date), `   ${narration.sbi(p)}--`, `TRANSFER FROM 4897694162091 / `, received(p) ? ' ' : money(p.paise), received(p) ? money(p.paise) : ' ', money(p.balance), ''].join('\t'),
          ),
          '**This is a computer generated statement and does not require a signature',
        ].join('\n'),
      ),
  },
  {
    name: 'ICICI .xls starting in the second column, zeros for empty amounts',
    period: true,
    make: (list) =>
      book(
        [
          [], [null, 'DETAILED STATEMENT'], [null, 'Account Number', '000405012345 ( INR )  - ORGANISER'], [null, 'Transaction Date from', '01/12/2026', 'to', '30/12/2026'], [],
          [null, 'S No.', 'Value Date', 'Transaction Date', 'Cheque Number', 'Transaction Remarks', 'Withdrawal Amount (INR )', 'Deposit Amount (INR )', 'Balance (INR )'],
          ...list.map((p, i) => [null, String(i + 1), slash(p.date), slash(p.date), '-', narration.icici(p), received(p) ? '0' : String(rupees(p)), received(p) ? String(rupees(p)) : '0', String(p.balance / 100)]),
          [null, 'Legends Used in Account Statement'], [null, 'VAT/MAT/NFS - Cash withdrawal at other bank ATM'],
        ],
        'biff8',
      ),
  },
  {
    name: 'Excel with real dates and numbers',
    make: (list) =>
      book(
        [
          ['Transaction Date', 'Particulars', 'Debit', 'Credit', 'Balance'],
          ...list.map((p) => [new Date(`${p.date}T00:00:00Z`), narration.kotak(p), received(p) ? null : rupees(p), received(p) ? rupees(p) : null, p.balance / 100]),
        ],
        'xlsx',
      ),
  },
  {
    name: 'Axis CSV with short headings',
    period: true,
    make: (list) =>
      csv([
        ['Name :- ORGANISER'], ['Statement of Account No - 912010056789012 for the period (From : 01-12-2026 To : 30-12-2026)'], [],
        ['Tran Date', 'CHQNO', 'PARTICULARS', 'DR', 'CR', 'BAL', 'SOL'],
        ...list.map((p) => [dash(p.date), '-', narration.axis(p), received(p) ? ' ' : (p.paise / 100).toFixed(2), received(p) ? (p.paise / 100).toFixed(2) : ' ', (p.balance / 100).toFixed(2), '248']),
        ['Unless the constituent notifies the bank immediately of any discrepancy, it will be taken as correct.'],
      ]),
  },
  {
    name: 'Kotak CSV with two Dr / Cr columns',
    period: true,
    make: (list) =>
      csv([
        ['ORGANISER'], ['Period', 'From 01/12/2026 To 30/12/2026'], [],
        ['Sl. No.', 'Transaction Date', 'Value Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr'],
        ...list.map((p, i) => [i + 1, `${dash(p.date)} 10:22:11`, dash(p.date), narration.kotak(p), `UPI-${p.ref}`, money(p.paise), received(p) ? 'CR' : 'DR', money(p.balance), 'CR']),
        ['Opening balance', '1,000.00'], ['Closing balance', '2,000.00'],
      ]),
  },
  {
    name: 'Canara CSV with every cell written as a formula',
    make: (list) => {
      const wrap = (value: string) => `="${value}"`
      const head = ['Txn Date', 'Value Date', 'Cheque No.', 'Description', 'Branch Code', 'Debit', 'Credit', 'Balance']
      return encode(
        [
          'Account Holders Name,="ORGANISER"', '', head.join(','),
          ...list.map((p) =>
            [`${dash(p.date)} 10:22:11`, named(p.date), '', narration.canara(p), '33', received(p) ? '' : money(p.paise), received(p) ? money(p.paise) : '', money(p.balance)].map(wrap).map((v) => (v.includes(',') ? `"${v.replaceAll('"', '""')}"` : v)).join(','),
          ),
        ].join('\r\n'),
      )
    },
  },
  {
    name: 'PNB CSV with amount and type, newest first',
    newestFirst: true,
    make: (list) =>
      csv([
        ['Transaction Date', 'Cheque Number', 'Amount', 'Dr/Cr Indicator', 'Balance', 'Narration'].map((t) => (t === 'Dr/Cr Indicator' ? 'Dr/Cr' : t)),
        ...list.toReversed().map((p) => [slash(p.date), '', (p.paise / 100).toFixed(2), received(p) ? 'CR' : 'DR', (p.balance / 100).toFixed(2), narration.pnb(p)]),
      ]),
  },
  {
    name: 'net banking page saved as HTML with an .xls name',
    make: (list) =>
      encode(
        `<html><body><table><tr><td>Statement of account</td></tr></table><table border="1"><tr><th>Date</th><th>Narration</th><th>Withdrawals</th><th>Deposits</th><th>Balance</th></tr>${list
          .map((p) => `<tr><td>${dash(p.date)}</td><td>${narration.axis(p)}</td><td>${received(p) ? '' : money(p.paise)}</td><td>${received(p) ? money(p.paise) : ''}</td><td>${money(p.balance)}</td></tr>`)
          .join('')}</table></body></html>`,
      ),
  },
  {
    name: 'PhonePe Business report with fee and settlement columns',
    creditsOnly: true,
    noBalance: true,
    make: (list) =>
      csv([
        ['Merchant ID', 'Transaction Date', 'Transaction Type', 'Merchant Reference Id', 'PhonePe Reference Id', 'Transaction UTR', 'Total Transaction Amount', 'Transaction Fee', 'Net Settlement Amount', 'Settlement UTR', 'Transaction Status'],
        ...list.map((p) => ['M12ABC', `${p.date} 10:22:11`, 'PAYMENT', `TX${p.ref.slice(4)}`, `T2612261022119876543210`, p.ref, (p.paise / 100).toFixed(2), '0', (p.paise / 100).toFixed(2), `YESAP6${p.ref.slice(0, 8)}`, 'COMPLETED']),
        ['M12ABC', '2026-12-05 10:22:11', 'PAYMENT', 'TXFAILED', 'T2612261022119876543211', '634012345678', '300.00', '0', '0.00', '', 'FAILED'],
      ]),
  },
  {
    name: 'Paytm Business report with quoted text cells',
    creditsOnly: true,
    noBalance: true,
    make: (list) =>
      csv([
        ['Transaction_ID', 'Order_ID', 'Transaction_Date', 'Transaction_Type', 'Status', 'Amount', 'Commission', 'GST', 'Bank_Transaction_ID', 'Customer_VPA'],
        ...list.map((p) => [`'20261226${p.ref.slice(2)}11'`, `'ORD${p.ref.slice(5)}'`, `'${dash(p.date)} 10:22:11'`, `'ACQUIRING'`, `'SUCCESS'`, `'${(p.paise / 100).toFixed(2)}'`, `'0.00'`, `'0.00'`, `'${p.ref}'`, `'${p.upiId}'`]),
      ]),
  },
]
