# From demo to first customers

Nothing here is done yet. The app has only run on one computer, with made-up data.

## 1. Try it with real files first

This is the biggest open question. The reader has never seen a real bank statement.

1. Open `/check`, add a real statement and any list of payment numbers from it. The file stays on your computer.
2. Compare the number of payments and the total with the statement.
3. If lines are missing or wrong, copy a few lines, change all names and numbers, and add them as a test in `test/engine`.

Do this for the banks your first users have. HDFC, SBI and Canara are a good start.

## 2. Ask before building more

Show the demo to five people who handled fees for a fest, club or class. Useful questions:

- How did you check payments last time, and how long did it take?
- Did anyone get in without paying? How did you notice?
- Would you have paid ₹299 for this? Who would approve that?

A message you can send:

> Hi, I built a tool that checks UPI payments for events. You add your Google Form answers and your bank statement, and it
> shows who really paid, who mistyped the number and who sent a fake one. The files stay on your phone or laptop.
> Can I check your last event with you? It takes 10 minutes and is free.

## 3. Put it online

Not tested. The steps follow how the app is built.

1. Create a PostgreSQL database, for example on Neon, and copy its connection address.
2. Create a web service, for example on Render, from the GitHub repository.
   - Build: `pnpm install --frozen-lockfile && pnpm build`
   - Start: `pnpm start`
   - Health check: `/healthz`
   - Node version: Render reads `engines` in `package.json`, which allows only Node 22, the version this was tested with
3. Settings: `DATABASE_URL`, `TRUST_PROXY=3`, and `BASE_URL` if you use your own domain.
4. Sign up on the site, then run `pnpm operator add you@example.com` with the same `DATABASE_URL`.
5. Open `/operator` and look under "Server". It must show the public address of your own connection. If it shows another one,
   change `TRUST_PROXY` by one and look again. With a wrong value all visitors share the same limits, and a busy event is
   stopped with "Too many tries". The 3 comes from another app on Render, where it was measured, not from this one.

The health check does not touch the database, so a short database break does not restart the app.

Free hosting falls asleep, and the first visitor waits. On an event day the gate must be fast, so use a paid plan for that day.

**Backups:** turn on daily backups in the database service. Losing the database means losing every ticket.

## 4. Email

Without email the app works, but organisers must send links themselves. Set `SMTP_URL` and `MAIL_FROM` from a mail provider, on
a domain you own, with the SPF and DKIM records they give you. Set `MAIL_DAILY_LIMIT` to the limit of your plan. The rest is
sent the next day, and a tenth of the limit is kept for account emails such as password resets.

[Free web services on Render cannot reach mail servers](https://render.com/docs/free) on ports 25, 465 and 587. Use a paid
service, or a mail provider that also offers another port, such as 2525.

## 5. Sell passes

Set `OPERATOR_UPI_ID`, `OPERATOR_NAME` and `OPERATOR_EMAIL`. An organiser pays by UPI, types the number, and the event is unlocked
at once. You check later on `/operator` with your own statement, using the same reader. If you refuse a payment, the pass is taken
back, and that organiser's next pass waits for your check.

## Your decisions

| Question | What is set now |
|---|---|
| Price | 50 confirmed paid registrations free, then ₹299 per event. A guess |
| Name | PakkaPaid. Not checked for trademarks or a free domain |
| Terms and privacy | Drafts in simple words. Have them checked before you take money |
| Taxes | GST and income tax rules are not covered here |
| Reports of fake events | You must answer them on `/operator`, where you can take down a page or block an organiser. Someone could use a page to collect money for an event that does not exist |
