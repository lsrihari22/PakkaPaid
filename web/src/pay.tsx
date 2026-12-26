import { plainRupees, rupees } from '../../shared/engine/money.ts'
import { upiLink } from '../../shared/upi.ts'
import { Qr, saveQr } from './qr.tsx'
import { CopyButton, ErrorText, useAction } from './ui.tsx'

interface Props {
  upiId: string
  payeeName: string
  paise: number
  note: string
  business?: boolean
}

const onPhone = () => matchMedia('(pointer: coarse)').matches

export function PayBox({ upiId, payeeName, paise, note, business = false }: Props) {
  const { error, run } = useAction()
  const link = upiLink({ upiId, payeeName, paise, note })
  const phone = onPhone()
  return (
    <div className={phone ? 'pay phone-first' : 'pay'}>
      <div className="pay-qr">
        {phone && <p>Or scan this from another phone:</p>}
        <Qr text={link} label={`UPI QR code: ${rupees(paise)} to ${payeeName}`} />
        <button type="button" className="button small" onClick={() => run(() => saveQr(link, `pay-${note.toLowerCase()}.png`, [`${rupees(paise)} to ${payeeName}`, upiId]))}>Save QR picture</button>
        <ErrorText>{error}</ErrorText>
      </div>
      <div className="pay-side">
        <dl className="pay-lines">
          <div>
            <dt>Amount</dt>
            <dd className="big"><span>{rupees(paise)}</span><CopyButton text={plainRupees(paise)} label="Copy the amount">Copy</CopyButton></dd>
          </div>
          <div>
            <dt>UPI ID</dt>
            <dd><span>{upiId}</span><CopyButton text={upiId} label="Copy the UPI ID">Copy</CopyButton></dd>
          </div>
          <div>
            <dt>Name you should see</dt>
            <dd>{payeeName}</dd>
          </div>
          <div>
            <dt>Note</dt>
            <dd><span>{note}</span><CopyButton text={note} label="Copy the note">Copy</CopyButton></dd>
          </div>
        </dl>
        {business && phone && <a className="button primary block" href={link}>Open my UPI app</a>}
        <details open={phone}>
          <summary>Paying on this same phone?</summary>
          <ol>
            <li>Copy the UPI ID.</li>
            <li>In your UPI app, choose “Pay to UPI ID” and paste it.</li>
            <li>Type {rupees(paise)}. Add {note} as the note if your app lets you.</li>
          </ol>
          <p>You can also save the QR picture and open it from the scanner in your UPI app. Some apps refuse this for amounts above ₹2,000.</p>
        </details>
      </div>
    </div>
  )
}
