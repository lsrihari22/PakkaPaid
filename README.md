# PakkaPaid

Know who really paid. Clubs, fests and classes collect fees on their own UPI ID, and people send a payment number or a
screenshot that may be wrong or fake. PakkaPaid compares those numbers with the organiser's bank statement and gives a
QR ticket only to people whose money arrived.

![The start page, with an example of real and false payments](docs/start.png)

## Try it

Needs Node 22 (22.13 or newer), pnpm, and PostgreSQL installed. The demo starts its own database server on port 5546.

```
pnpm install
pnpm demo
```

The terminal prints the addresses, two logins and a made-up bank statement to drop in. Everything resets at each start.

## What it does

- **Registration page** with ticket types, seats and your own questions. People pay your UPI ID directly: no gateway, no commission.
- **Numbers of the wrong kind are refused at once.** PhonePe's own `T…` ID or Google's own ID is explained, not accepted.
- **Drop in the statement** as PDF (also with a password), Excel or CSV. Everyone is sorted: paid, probably paid
  (a typo, with both numbers shown), same number twice, paid less, not in the statement, or newer statement needed.
- **A second look where it matters.** A payment from an account with another name, or from long before the person registered, is
  listed first instead of being confirmed with the rest.
- **QR tickets** appear on each person's page, and by email if a mail server is set. Free tickets are not mailed by themselves,
  because anyone could type a stranger's address. The organiser can send them.
- **Gate scanner** in any phone browser, from a link. Each ticket works once, also with several gates.
- **Free checker** at `/check` for people who already use a Google Form. No account.

![Paying, checking, the ticket and the gate on a phone](docs/phones.png)

## The bank statement stays on the device

The browser reads and matches the statement. For each confirmed person the payment number, amount and date are saved, and for
each check the last date and the number of payments. A [browser test](e2e/flow.spec.ts) records every request during a check and
fails if the file, its password or anyone else's payment is sent.

## Limits you should know

- **It has not read a real bank statement yet.** The layouts were rebuilt from public examples of HDFC, SBI, ICICI, Axis, Kotak,
  PNB, Canara, Google Pay, PhonePe and Paytm. Real files can differ. When lines cannot be read, the page says how many
  instead of guessing.
- Payments are confirmed when you add a statement, not live.
- The gate needs internet.
- One payment used in two events of the same organiser is noticed. With two different organisers it is not.
- A registration keeps its seat for one hour without a payment number, and for a day after the organiser asks for a correction.
  One phone number or email can hold seats for 20 people until the organiser confirms them. Someone with many phone numbers can
  still block seats.
- Each organiser can send 1,000 emails a day. The rest find their ticket on their page. Each event sends at most 100 lost links a day.

## Run it for real

```
cp .env.example .env
pnpm install
pnpm build
pnpm start
```

Set `DATABASE_URL` to a PostgreSQL database and `BASE_URL` to your public address. Database changes run at start.
[docs/launch.md](docs/launch.md) lists the steps for hosting, email and selling passes.

## How it is built

| Folder | What is in it |
|---|---|
| `shared/engine` | Reads statements and forms, and decides who paid. No server or browser code, so it runs in both and in tests |
| `server` | Express API, sessions, email queue, PostgreSQL through plain SQL |
| `web` | React pages and one stylesheet |
| `migrations` | Database changes, in order |
| `test`, `e2e` | Engine, API and browser tests |

A few choices that shape the code:

- **A bank statement is evidence, a screenshot is not.** Nothing uncertain is confirmed without a click.
- **One payment can cover several people, but never more than its amount.** Matching works on groups of people and payments
  that share a number, so a father paying once for two children is fine and a shared screenshot is not.
- **PDF tables are rebuilt from word positions.** Banks put descriptions above, below or beside the date. The reader tries
  each grouping and keeps the one where every payment has exactly one reference, then checks it against the running balance.
- **Seats, tickets and emails are decided in the database,** with row locks, so two people cannot take the last seat and two
  gates cannot admit one ticket.

## Development

```
pnpm dev            # API on 4420, website on 5190
pnpm typecheck
pnpm test           # engine and API tests
pnpm e2e            # browser tests, including accessibility, a fake camera and WebKit
```

Install the test browsers once with `pnpm exec playwright install chromium webkit`.
