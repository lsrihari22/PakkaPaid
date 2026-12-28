import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Footer, Shell, useApp, useTitle } from '../ui.tsx'

function Page({ title, children }: { title: string; children: ReactNode }) {
  const { info } = useApp()
  useTitle(title)
  return (
    <Shell>
      <article className="prose">
        <h1>{title}</h1>
        {children}
        {info.operatorEmail && <><h2>Contact</h2><p>Write to <a href={`mailto:${info.operatorEmail}`}>{info.operatorEmail}</a>.</p></>}
      </article>
      <Footer />
    </Shell>
  )
}

export const Privacy = () => (
  <Page title="Privacy">
    <p>PakkaPaid helps organisers see which event fees really arrived. This page says what is stored, who sees it and when it is deleted.</p>
    <h2>Bank statements</h2>
    <p>The statement is read by the browser on the organiser’s own device. The file, its password and its other lines are not sent to us. When the organiser confirms a registration, we save the payment number, the amount and the date with it. If the line has no number, we save a short code made from it instead, to notice if it is used twice.</p>
    <p>For each check we also save the last date in the statement, how many payments it has, and how many people were found paid or not. The event page shows from this when the last check was.</p>
    <p>In the free checker, the form answers also stay on the device. Nothing from it is sent to us.</p>
    <h2>If you register for an event</h2>
    <p>We store your name, email, phone number, your answers, and the payment numbers you give. The organiser of that event sees them. Volunteers at the gate see your name, ticket and code, but not your phone or email.</p>
    <p>The organiser decides what is asked and why. To correct or delete your details, ask the organiser.</p>
    <h2>If you organise an event</h2>
    <p>We store your name, email and your events. Your password is stored only as a scrambled value that cannot be turned back.</p>
    <p>Tickets and questions about payments are sent by email in your name. When people answer such an email, it goes to the email address of your account, so they can see that address.</p>
    <h2>Deleting</h2>
    <p>Registrations are deleted 180 days after the event. Organisers can delete an event or their whole account at any time, which deletes all registrations with it. Only a page that we took down stays until we have dealt with it, because people who paid may need its data. If you bought an event pass, we keep its payment number, amount and date for our accounts.</p>
    <p>If someone reports an event page, we keep the report with the title and UPI ID of the event and the organiser’s name and email, also after the event is deleted. It is deleted 180 days after we have dealt with it.</p>
    <h2>Cookies and tracking</h2>
    <p>There is one cookie, which keeps organisers logged in. There are no ads and no tracking. Your browser remembers the link to your own registrations, so you can find them again on the same device.</p>
  </Page>
)

export const Terms = () => (
  <Page title="Terms">
    <h2>What PakkaPaid is</h2>
    <p>PakkaPaid is a tool for registrations, tickets and checking payments. It is not a bank, a payment gateway or an escrow. People pay the organiser directly by UPI. We never receive or hold that money, so refunds are between you and the organiser.</p>
    <h2>If you organise an event</h2>
    <ul>
      <li>Only collect fees for real events that you are allowed to run.</li>
      <li>Check that the UPI ID is right and belongs to you or your organisation.</li>
      <li>Follow the rules of your bank and your institution. Some accounts have limits on how many payments they can receive.</li>
      <li>Ask only for details you need, and use them only for the event.</li>
      <li>The check is as good as the statement you add. Talk to people before you refuse them entry.</li>
    </ul>
    <h2>If you register for an event</h2>
    <p>Give your own payment number. Compare the name in your UPI app with the name on the page before you pay. If a page looks wrong, use “Report this page”. If you lost money to a fraud, call 1930 or go to cybercrime.gov.in.</p>
    <h2>Event passes</h2>
    <p>A pass removes the free limit for one event. It is paid once by UPI. If the payment cannot be found, the pass is withdrawn. People you already confirmed keep their tickets.</p>
    <h2>Taking pages down</h2>
    <p>We can take down pages that mislead people, pretend to be someone else, or break the law.</p>
    <h2>No guarantee</h2>
    <p>We work carefully, but the service can have errors or be unavailable. As far as the law allows, we are not liable for losses from using it. See also how we handle <Link to="/privacy">privacy</Link>.</p>
  </Page>
)
