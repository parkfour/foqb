# Changelog

What changed in each release of FOQB, for the people using it. Upgrading a
self-hosted instance is covered in [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).

## 0.9.1 (beta) — 2027-01-02

The public API now covers most day-to-day work in a book, so a script or a
mobile app can be built on it, and plugins can add endpoints of their own.
This release also fixes reports that came out too low in large books.
Upgrading applies migrations 106 to 108.

**Check your figures if a book is large.** Aging, sales tax, 1099, income by
class and EU VAT reports, and what's owed on a mortgage note, could read only
the first 1,000 rows, so their totals were too low in a book with more. Run
any you relied on again.

### The API

[docs/API.md](docs/API.md) has every endpoint.

- **Bank feed:** categorize, split, ignore and re-open transactions. A book
  with no Plaid or SimpleFIN can have its transactions sent in by a script.
- **Receipts:** list, upload, download and delete attachments.
- **Accounts:** each one's balance, and what was posted to it.
- **Customers, vendors, classes and items:** list, add and change them.
- **Invoices and bills:** record payments, void them, and get an invoice's
  PDF (Latin, Greek and Cyrillic text only; the app's own PDF has no such
  limit).
- **Estimates and credit memos:** make them, invoice an estimate, apply a
  credit.
- **Mileage and hours:** add, change, book and invoice them.
- **Budgets and tags:** change, copy and move budgets; edit tags and set an
  entry's.
- **Reports:** net worth, income summary, aging, sales tax, income by class,
  the Statement of Cash Flows and 1099 totals.
- **Backup:** a book's backup file (owners only) and the list of its
  attachments.
- **`GET /me`** says who a token belongs to and what it can do.
- A report on a book that isn't yours now answers 403 instead of 400, and a
  429 frees its `Idempotency-Key` so the request can be sent again.

### Plugins

- **Plugins can add API endpoints**, at `/api/v1/plugins/<plugin id>/…`, for
  the books they're on in ([docs/PLUGINS.md](docs/PLUGINS.md#api-endpoints)).
  The first ones: a Stripe payment link for an invoice, emailing an invoice,
  mortgage notes and their 1098 figures, property values, and the EU VAT
  summary.

### Fixes

- **A receipt stays with its transaction.** Changing the category of a
  categorized bank transaction, or re-opening it and categorizing it again,
  left its attachments behind on the voided entry. They now move to the new
  one. Receipts left behind before this are still on the voided entries.
- **Paying an invoice or bill from an account in another currency is
  refused.** Matching a EUR 100 bank transaction to a $100 invoice marked it
  paid, but moved receivables by the converted amount. This didn't affect
  invoices and bills that are themselves in another currency. A payment
  matched that way before this is still booked as it was.
- A bank account that's no longer linked kept its bank's last balance, and
  the next sync of another bank could change its opening balance to cancel out
  a statement imported since. It now stays as it was. If you imported
  statements into an account that was once linked, check its opening balance.
- Two people booking the same year's mileage, or invoicing the same
  customer's hours, at the same moment could each book all of it. The second
  is now refused. Booking more than a couple hundred trips at once could post
  the entry but leave the trips marked as not booked; that's fixed too.
- A Site Admin couldn't delete a book that had an estimate, a credit memo,
  hours with a customer, a sales tax rate with its own account, Stripe set up,
  an investment trade or a recurring journal entry.
- A bank transaction can no longer be categorized to the account it's in,
  which booked an entry that cancelled itself out.
- Net worth leaves out a property whose purchase date hasn't come yet.
- The backup download in Settings is sent in pieces, so a large book's isn't
  stopped by Vercel's 4.5 MB limit.

### Known limits

- Attached receipts and documents still aren't in an organization's backup
  file. Back up the database too
  ([docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)).
- Payment forms still list bank transactions from accounts in another
  currency; choosing one is refused with an error.
- An API token reaches every book you belong to. Editing and deleting rules,
  adding accounts and setting plugins up are done in the app.

## 0.9.0 (beta) — 2026-12-30

The first beta. FOQB now has what 1.0 is meant to have, for business and
household books; from here to 1.0 the work is fixing what people find. This
release closes a gap in API tokens and finishes a few loose ends. There are no
new database migrations since 0.8.8; upgrading from 0.8.7 applies 102 to 105.

- **Turning on two-factor revokes your API tokens.** A token stands in for
  the second factor, so one made before you had it kept full access
  afterwards. Now turning two-factor on revokes the tokens you had; make new
  ones after. **If you made a token on 0.8.8 and turned two-factor on later,
  revoke that token yourself** under Settings → API tokens.
- **Classes on the Register.** In a book with classes, an uncategorized
  transaction has a class list above its category list, so a class no
  longer needs Split.
- **API retries after a crash.** A write that crashed on the server left its
  `Idempotency-Key` marked as still running, and retries were refused for
  about a day. The key is now freed.
- **Small fixes.** The browser no longer fills your email and saved password
  into a new organization's name and owner-removal secret. On a narrow
  window, the chart of accounts scrolls instead of running off its card, and
  the dates under Apply to past transactions no longer overlap.

New since the 0.8.0 alpha: values for properties and other assets,
statements emailed as PDF, reconciliation reminders, a reworked dashboard and
menu, tags, rules with several conditions and actions, savings goals,
expected bills, recurring journal entries, invoices and bills in another
currency, and a public API. The entries below have the details.

Known limits in this beta:

- Attached receipts and documents aren't in an organization's backup file.
  Back up the database too ([docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)).
- Amounts on an invoice or bill in another currency are entered in the
  book's currency.
- An API token reaches every book you belong to; it can't be limited to one.
  The API can't yet record payments, categorize the bank feed, or edit or
  delete rules ([docs/API.md](docs/API.md)).
- The month-end projection on Cash Flow doesn't count income still to come.
- Zillow estimates are experimental: not yet tried against a live provider.

## 0.8.8 (pre-beta 5) — 2026-12-24

The fifth pre-release of the 0.9 beta: tags and a rule engine, savings
goals, expected bills and recurring journal entries, invoices and bills in
another currency, and a public API. Upgrading applies migrations 102 to
105; existing categorization rules move to the new rules, unchanged.

- **Tags.** Label journal entries with any number of tags ("Vacation 2026",
  "Reimbursable", "Kitchen remodel") on the Register, Bank Transactions or
  Journal Entries, manage them on the new Tags page, and narrow those pages,
  the Income Statement, the General Ledger and Cash Flow to one tag. Tags
  are in book backups.
- **Rules with several conditions and actions.** Rules now sit in groups
  that run by priority, and a rule can test the description, memo, amount,
  money in or out, bank account, date, day of the month, currency or a tag,
  all or any of them, negated or not. It can then categorize, set a class,
  set or add to the memo, add or remove a tag, split by percentage or fixed
  amounts, ignore, or book a transfer. **Test rule** previews what a rule
  would change in the feed without changing it, and **Apply to past
  transactions** runs rules over a date range or account (leaving locked
  periods, payments and transfers alone). Your existing rules were carried
  over unchanged, each still winning at its first match; their priorities
  were renumbered 10, 20, 30… in the order they already ran.
- **Savings goals.** Set money aside in a checking or savings account for
  something (a car, an emergency fund) and watch it grow toward a target,
  without moving any money in the books. Goals show on Net Worth and the
  Budget.
- **Recurring journal entries.** Rent, a paycheck's split or a monthly
  transfer can post itself weekly, every two weeks, twice a month,
  monthly, quarterly or yearly, or wait as a draft to look over.
- **Bills this month.** Turn a charge on Recurring Charges into an
  expected bill; the Budget and Cash Flow then show which bills are paid,
  which are still to come, and where your bank accounts should end the
  month.
- **Move money between envelopes** on the Budget, in one step.
- **Invoices and bills in another currency.** Give an invoice or bill a
  currency and the rate on its date (looked up from the European Central
  Bank's history, or typed in). Paying it in that currency books the
  realized exchange gain or loss. Amounts are still entered in your book's
  currency.
- **A public API.** Make a personal access token in Settings and read or
  write your books from scripts and other apps at `/api/v1`: accounts,
  journal entries, the bank feed, tags, rules (with a dry run), budgets,
  savings goals, reports, invoices and bills. A token acts as you and can
  do only what your role allows. Self-hosters turn it on with
  `SUPABASE_JWT_SECRET` ([docs/API.md](docs/API.md)).
- **Foreign amounts on any line.** A journal line can note what it was in
  another currency (`€42.00 @ 1.08 → $45.36`), shown on the entry.
- **Security updates** for axios, papaparse and semver.

## 0.8.7 (pre-beta 4) — 2026-12-13

The fourth pre-release of the 0.9 beta: a reworked dashboard and menu after
two outside design reviews, household journal entries, RentCast lookups
that last the month, and security updates.

- **Household books can make a journal entry.** Since 0.7, Bank
  Transactions has hidden the entry form in a household book, expecting
  it on Journal Entries, where it never arrived, so there was no way to
  post a correction by hand. It's now on Journal Entries for anyone who
  can edit the book, and a new entry shows in the list as soon as it's
  posted.
- **RentCast's free lookups go further.** Property values now asks RentCast
  about each property once a month instead of weekly, so its free 50 a month
  cover about 40 properties instead of 9. The monthly limit now counts every
  book that uses the same key (before, two books sharing a key could each
  spend the full limit, and RentCast billed the extra). An address RentCast
  has no value for isn't asked about again for a month.
- **Saving a setting shows it straight away.** Turning a plugin on or off in
  Site Admin, or changing a member's role, the book currency, or a choice in
  the book's settings (tax form, A/R, A/P and sales tax accounts), saved but
  went on showing the old choice until the page was reloaded.
- **A new business book starts with next steps.** Until anything is booked,
  the dashboard shows how to get going (connect a bank, check the chart of
  accounts, bring in older months) instead of a page of $0.00. Viewers see a
  note that the book is still empty.
- **Dashboard periods.** The cards can show this month, last month, this
  quarter or this year.
- **A clearer dashboard.** The first card is now called Total Assets, because
  it adds up every asset account, not just cash. Each card says what period
  it covers, a loss shows in red and in parentheses, and the Needs Review
  card stands out when transactions are waiting. Transaction statuses read
  "Needs review", "Matched" and "Ignored", each in its own color, and
  amounts line up on the right. The year-over-year chart keeps one color for
  income and one for expenses, says so when there's nothing to chart, and
  switches between Graph and Table with two buttons. Its labels stay
  readable on a phone. If the dashboard can't load your bank transactions,
  it shows an error instead of an empty book.
- **Easier on a phone.** The header no longer pushes Account and Log out off
  the screen, and the menu button sits in the header instead of floating
  over the page.
- **Easier to find your way around.** The business menu is grouped (Daily,
  Sales & Purchases, Books, Track, Reports & Admin). The Customers and
  Vendors menus say "All Customers" and "New Customer" instead of "Edit" and
  "Add", and "Enter Invoice" under Vendors is now "Enter Bill". The
  "transactions waiting" reminder now opens the transactions that need
  review.
- **More dashboard polish.** The period choice says which cards it changes,
  is a 2x2 grid on a phone, and a page that's loading shows a placeholder
  instead of the old page. A line under it says when the bank feed last
  synced and how far the books are reconciled. Recent Transactions has a
  "View all" link, underlined names, short dates, and stacked rows on a
  phone; Total Expenses opens the expenses part of the income statement. The
  year-over-year chart uses round axis numbers, darker hatched bars for last
  year, leaves last year out when it has nothing in it, and its table drops
  empty months and ends with totals. Every negative amount on the dashboard
  is in parentheses. The empty book's steps add "Create an invoice", and the
  "waiting transactions" reminder no longer repeats the Needs Review card.
- **Header and menu.** Switching books is a button that opens a list, so
  moving through the choices no longer switches the book. The connection
  badge shows only when you're offline. On a phone the menu closes with
  Escape, returns to the menu button, and leaves the page behind it alone;
  on a wide screen it stays in place as the page scrolls.
- **A getting started guide.** "Getting started" at the bottom of the menu
  opens a walk-through of the first day with a new book: connecting banks,
  categorizing, reconciling, invoices and bills, and adding people.
- **Accessibility.** A "Skip to main content" link, a page heading for
  screen readers, and darker sidebar footer text. The app's text now uses
  the Geist font it was meant to, instead of Arial. Keyboard focus shows a
  clear outline everywhere, buttons are bigger on a phone, links that open a
  new tab say so, the chart describes its totals to screen readers, and a
  page that fails to load offers Try again.
- **Security updates.** Next.js 16.4.6 (fixes for cache and response
  disclosure advisories) and DOMPurify 3.5.1, used when making PDFs (a
  sanitizer bypass).

## 0.8.6 (pre-beta 3) — 2026-11-27

The third pre-release of the 0.9 beta: a nudge to keep reconciling, two
fixes found while closing out a book, and security tidying from GitHub's
code scanning.

- **A reminder to reconcile.** An account whose last reconciled statement
  is more than 40 days old is tinted in Bank Balances and the Chart of
  Accounts; hover the row to see how many days it's been. Each book sets
  its own age (Settings → Organization Settings), and anyone can turn the
  reminder off for themselves under Settings → Reminders.
- **Journal Entries in a business book's menu.** Only household books
  listed it, so a business book's entries could only be found by typing
  `/journal`.
- **Between Your Books shows what it will post.** After a reload or going
  Back, the browser put the last entries back into the form while the form
  itself started blank, so the page could show one entry (even both kinds
  ticked) and post another. The form now always starts clean.
- **Code-scanning fixes.** The CI workflow runs with read-only repository
  access by default, logged values are passed as arguments rather than
  built into the message, and tests match mock URLs on exact host names.

## 0.8.5 (pre-beta 2) — 2026-11-25

The second pre-release of the 0.9 beta: three loose ends from the first
one, in net worth history and split transactions.

- **Net worth history counts investment gains.** The chart counted
  holdings entered as trades at what they cost, while today's figure used
  their market value. Each point now values them at the latest price on or
  before its date, so the chart and today's figure agree.
- **Split lines can take a class,** in the Register and on Bank
  Transactions, when the book has classes.
- **Splits on an account in another currency** show their amounts and
  totals in that account's currency, not the book's.

## 0.8.4 (pre-beta 1) — 2026-11-16

The first pre-release of the 0.9 beta. 0.9 is a cleanup release: no new
areas, just loose ends tied off across the books, from credit memos and
inventory costs to bank feeds on accounts kept in another currency. This
build is up for a few days of testing; whatever turns up gets fixed before
it's called 0.9.0.

- **Unapplied credit memos show where they count.** A credit memo not yet
  applied to an invoice already lowered Accounts Receivable, but it was
  missing from AR Aging, customer statements and the customer's current
  balance. It now appears in all three as a credit, aged from its date.
- **Bank feeds on accounts in another currency.** Bank feeds and statement
  imports now work on an account kept in another currency than the book's.
  Each row is booked at a rate (the exchange-rates plugin's quote, or one
  you set on Bank Transactions) and shown in both currencies; the Register
  shows it in the account's currency.
- **Statements by email come with a PDF.** Email statement now attaches the
  statement as a PDF, and long invoices and statements make multi-page PDFs
  instead of running off the first page.
- **Classes in more places.** Posting a bank transaction and turning an
  estimate into an invoice can set a class, and changing a bank
  transaction's category no longer drops its class.
- **Voiding a bill puts back the average cost** of the items bought on it.
- **Time that can't be invoiced says why.** Billable hours with no service
  item or rate are marked as such, instead of adding an unexplained $0.00.
- **Creating or restoring another book switches to it.**
- **The old Inventory page is gone;** track stock on Items. Anything entered
  on it is kept in the database and in backups.
- **Backups say what they leave out.** A book backup doesn't include
  attached files (receipts, statements); Settings now says so, and the
  database backup is what keeps them.
- **Smaller fixes.** `/customers/payments` and similar addresses show "not
  found" instead of an error page; the payroll employee table works with
  screen readers.
- **Upgrading** applies migrations 099 and 100. GitHub releases are now
  made from this changelog.

## 0.8.3 (alpha) — 2026-11-04

- **Dependency security updates.** follow-redirects 1.16.2 (used by the
  Plaid client; a high-severity advisory about credentials following a
  redirect) and nodemailer 10.3.1 (used by the email-invoices plugin;
  advisories where a crafted address could add a recipient). No other
  changes from 0.8.2.

## 0.8.2 (alpha) — 2026-11-04

- **$0 bank rows come in ignored.** A $0 row from a bank feed or a
  statement import can't be categorized, so it no longer sits in
  Unreviewed and keeps the uncategorized reminder up. Rows already stuck
  there can be cleared with **Ignore** on the Bank Feed.
- **Security fixes.** Connecting a new bank now needs a role that can
  write to the book; a damaged stored bank token is refused cleanly;
  outgoing requests (webhooks, plugins) also refuse IPv4-compatible and
  IPv4-translated IPv6 addresses.
- **Re-linking a bank** matches each incoming transaction to the one
  already booked by payee name first, so two same-day rows for the same
  amount keep their own categories and memos.

## 0.8.1 (alpha) — 2026-10-27

- **Property values, side by side.** The Property values plugin now
  values each property, and the property securing each mortgage note, from
  up to three sources, each with its date:
  - FHFA's house price index: what was paid × the area's index now ÷ its
    index the quarter it was bought (metro division, metro area, state or
    US, picked from the address), with both quarters shown. Needs a free
    FRED API key.
  - RentCast's estimate from nearby sales, weekly, with its range. Needs a
    RentCast key; its free plan's 50 lookups a month are guarded by a
    monthly limit per book (40 unless changed).
  - A Zillow estimate, where the instance has a property-data API.
  Keys go in Settings → Plugins → Property values. Estimated values are
  replaced only when the book asks, with the source it picks; **Replace
  estimated values weekly** now uses the index value unless the book picks
  another, so a book that had it on for Zillow should pick Zillow again.
- **Other assets.** Properties & Assets has a list of its own for
  anything else of value (collectibles, jewelry, art, a vehicle): a name and
  a value, with what it cost and when if you like. Net worth's "Vehicles &
  Other" is now **Other Assets**, and includes them.
- **Plugin on/off is a choice, not a checkbox.** *Active* or *Off*, with
  the one in force marked "(now)"; Save lights up when anything in the card
  has changed. The old checkbox's label said what was saved, not what was
  ticked. After a save each setting now shows what was saved (a select used
  to jump back to its first option).
- **New books start with the start-up assistant on**, unless a Site Admin
  turned it off.

## 0.8.0 (alpha) — 2026-10-26

The alpha: FOQB is now largely feature complete for a small business and a
household. 0.9.0, the beta, is for cleanup.

### Business books

- **Estimates.** Quote a customer, mark it accepted or declined, and turn
  it into an invoice in one step. Nothing is booked until it's an invoice.
- **Credit memos.** Give credit back to a customer, applied to one of
  their open invoices or held until it is.
- **Void a paid invoice or bill.** Its payments are undone too, and their
  bank transactions go back to the feed to match again. Reconciled entries
  and closed periods are still protected.
- **Cost of goods sold.** Give a tracked item an inventory account and a
  cost of goods sold account. Bills buy it into inventory at average cost;
  invoices move that cost to cost of goods sold and take it off the count.
- **Classes.** Tag invoices, bills and journal lines with a class (a
  department, a location), and see the **Profit & Loss by Class**.
- **Time tracking.** Log hours by customer and service, and turn a
  customer's unbilled hours into an invoice.
- **Mileage log.** Business trips at the IRS standard rate for each
  trip's date, booked as one entry when you're ready.
- **Customer statements.** A printable statement for any customer and
  period: what they owed coming in, each invoice and payment, and what's
  due.
- **Recurring invoices and bills create themselves** on their dates, in
  the book's timezone, catching up on any days missed.
- **New reports:** Statement of Cash Flows, General Ledger, Profit & Loss
  by Class, and Foreign Currency Balances.
- **Accounts in other currencies.** A bank, card or loan account can be
  kept in another currency. Lines on it carry the foreign amount and the
  rate; **Foreign Currency Balances** revalues them at today's rate.

### Household

- **Investments.** Record buys and sells by symbol, set prices by hand or
  with the new **Security prices** plugin, and see each holding's value,
  cost and gain. Net worth counts holdings at market value.
- **Envelope budgeting.** A **To assign** figure shows income not yet
  budgeted, and one button makes every category an envelope that carries
  its balance from month to month.
- **Recurring Charges.** Subscriptions and other repeating charges, found
  in the bank feed, with what they cost a year.
- **Property values plugin (new).** Updates each property's estimated
  value weekly from a Zillow estimate, through a property-data API the
  instance subscribes to.

### Everywhere

- **Re-importing a journal entry CSV books each entry once.** Entries
  already imported are skipped and counted.
- **A bank's correction to a transaction is applied by itself** when it's
  a plain categorized one; anything else is still held for you.
- **The email-invoices plugin sends overdue reminders**, a set number of
  days apart.

### Plugins that need a tax professional

- **Payroll (US) and EU VAT (new).** Both carry a large disclaimer and do
  nothing until a Site Admin acknowledges it for the instance and each
  book's owner acknowledges it for their book. A new version of the
  disclaimer asks again.
- **Payroll** withholds federal income tax from the IRS Publication 15-T
  tables (2026), Social Security, Medicare and FUTA, and state and local
  tax at flat rates you enter; posts one entry per paycheck; and drafts the
  figures for Forms 941, 940 and W-2. It files and pays nothing.
- **EU VAT** keeps your country's rates as tax rates, marks reverse-charge
  customers, and totals output and input VAT for a period. It files
  nothing and doesn't handle OSS or each country's return boxes.

### For plugin authors

- **Ten new events:** invoices and bills voided, estimates created and
  accepted, declined or invoiced, credit memos, customers and vendors
  added, and, recorded by the database whatever made the change, every
  journal entry posted, every bank transaction imported, and the books
  being closed. A credit memo applied to an invoice now fires
  `invoice_payment:recorded`, as every payment should.
- **Invoice notes and checks.** A plugin can print lines at the foot of an
  invoice and its PDF, and refuse an invoice before it's saved. The EU VAT
  plugin uses both: your VAT number, the reverse-charge wording, and no VAT
  charged to a reverse-charge customer.
- **Reports** of a plugin's own, under Financial Reports (the VAT summary
  and payroll's draft forms are there now).
- **Slots on estimates and customer statements**, which the email plugin
  uses to email them.
- **Shared mail, bank feeds and sales tax lookup.** A plugin can send mail
  as the book through whichever plugin has a mail server, bring in a bank
  feed FOQB doesn't build in (GoCardless, say), or look up sales tax rates
  by address under Settings → Sales tax.
- **Webhooks** can subscribe to all of these events.

### Fixes

- **Webhooks respect the book's switch.** A book with the Webhooks plugin
  turned off now sends nothing, even to webhooks it set up earlier.
  Previously they kept receiving events.
- Accounts in another currency are no longer offered in forms that can't
  record a foreign amount (bills, payments, items, credit memos and
  others), where choosing one failed.
- Updating investment prices is for owners and accountants, and a price
  that couldn't be saved is reported.

### Not yet (planned for 0.9.0)

- Unapplied credit memos lower Accounts Receivable but aren't in AR Aging
  or on statements.
- Voiding a bill doesn't undo its change to an item's average cost.
- Bank feeds on accounts in another currency aren't converted.
- Net worth history doesn't include investment gains; today's figure does.

## 0.7.0 — 2026-10-25

### Business books

- **Sales tax rates.** Name each rate you collect (state, city, county),
  each with its own liability account. An invoice can carry several; each
  is rounded on its own and listed on its own line on the invoice and its
  PDF. A new **Sales Tax** report shows what's owed to each agency.
- **1099-NEC.** Mark a vendor as a contractor, and the **1099-NEC** report
  totals what you paid each one in the year, by payment date, and flags
  those over the filing threshold ($600 through 2025, $2,000 from 2026).
  Payments by card are left out, as the IRS asks.
- **Stripe payments plugin (new).** Each invoice gets a payment link the
  customer pays by card. When Stripe says it's paid, the payment is
  recorded against the invoice, once, in the account you choose. Each book
  uses its own Stripe account.

### Household

- **Budget rollover.** Mark a category **Roll over** and what's left of
  its budget carries into the next month: a sinking fund for car repairs,
  say, or the holidays.
- **Between Your Books.** One event posted to your household and a
  business at once: a business expense on a personal card, an owner's
  draw, money put into the business. Each side links to the other.
- **Suspended businesses in net worth.** One suspended before its books
  were closed (its period lock date) is no longer listed. One suspended
  after is listed greyed out, with what was booked after the close.

### Everywhere

- **Attachments.** Add receipts and documents (PDFs and photos) to any
  journal entry, bill or bank booking. The receipt-scanning plugin keeps
  the photo it read.
- **SimpleFIN bank feed.** Connect banks through a SimpleFIN Bridge
  (about $15 a year, no approval needed) as well as Plaid. Accounts and the
  last 90 days come in, then new transactions every few hours, dated in
  the book's timezone.

### Plugins

- **Every plugin is available unless the operator says otherwise.** With
  `FOQB_PLUGINS` unset, an instance runs all of them; a list still narrows
  it, and `none` still turns them all off. Site Admin and each book's owner
  choose from there, as before, so nothing turns on in a book by itself.
- A plugin's own settings (keys, mail server, webhooks) are now inside its
  card under **Settings → Plugins**, and show as soon as it's turned on.

### Fixes

- A balance that rounds to zero shows as $0.00, not -$0.00.

## 0.6.0 — 2026-10-25

### Plugins, book by book

- **Choose plugins per book.** A book's owner can turn each plugin on or off
  under **Settings → Plugins**. A plugin that's off disappears from that
  book's menus and pages.
- **Site-wide control.** A Site Admin sets each plugin under **Site Admin →
  Plugins**: *Off* (hidden in every book, and its background work stops),
  *Books choose* (off in a book until its owner turns it on) or *On for
  every book*. An instance can now list every plugin in `FOQB_PLUGINS` and
  decide the rest in the app.
- **Upgrading:** plugins now start off. After upgrading, turn on the ones
  you use, for every book in Site Admin or one book at a time in Settings.
- Plugins can offer their own settings to a book's owner.

### Net worth across currencies

- A household's net worth now lists every business you own, including one
  that keeps its books in another currency. Before, such a business was
  silently left out.
- **Exchange rates plugin (new).** With it, that business is added at the
  European Central Bank's reference rate, marked "≈" with the rate and its
  date. It's an estimate, only shown: nothing converted is recorded in any
  book. Without a rate (the plugin is off, or the rate service is down or
  out of date), the business is listed but not added, and the page says so.

### Statement import

- When a statement can't be read, the importer says exactly what it couldn't
  find (the period, account number, opening or closing balance), or by how
  much the transactions read miss the closing balance.
- **Inspect document structure** shows the lines read, with the dates,
  amounts, balances and account number found in them, to help add a reader
  for that bank's layout. Nothing is imported from there.

### Other

- The version shown at the bottom of the menu opens this changelog.

## 0.5.2 — 2026-10-22

- The register opens several times faster on large books: it reads one page
  of rows, checks what each row can do in one step, and draws 200 rows at a
  time.
- Reports and sign-in checks are faster.

## 0.5.1 — 2026-10-22

- New guide to drilling down from any figure (docs/DRILL_DOWN.md).

## 0.5.0 — 2026-10-22

- **Drill down everywhere:** a figure that's a sum opens what it adds up,
  layer by layer, down to the transaction in the register.
- **Net worth history** is worked out from the books: daily for the last six
  months, then month by month.
- **Bank Transactions** covers the whole feed, with search and filters, for
  households too; any row can be fixed however old it is.
- **Ignore** a transaction straight from the register.
- A categorization rule can be limited to one bank account.
- Switching books can land on a page in the other book.
- A Site Admin can delete a book that has a mortgage note.

## 0.4.2 — 2026-10-22

- Security updates (Next.js).

## 0.4.1 — 2026-10-22

- **Each book has a currency**, shown wherever amounts are, and fixed once
  anything is booked.
- An owner can add someone who already has a login to their book.
- Coming back after a while, a notice says how many transactions are waiting
  to be categorized.
- A household's net worth chart starts when the start-up assistant is done.
- You can change your own password under Settings.
- Statement import refuses a statement for an account already reconciled
  through it, reads PDFs in older Safari, and no longer guesses an account
  for a statement without an account number.
- Net Worth counts a 403(b), 457(b) or HSA as an investment.

## 0.4.0 — 2026-10-21

- **Plugins:** email invoices, webhooks, receipt scanning, statement import,
  mortgage notes and a start-up assistant, each off until turned on.
  Plugins can add pages, menu links, statement readers and private
  add-ons of your own.
- **Bank feed:** bank balances, editable transactions and accounts, matched
  transfers, re-linking, adding accounts to an existing connection, the full
  register history and opening balances.
- **Household books:** tag accounts with Form 1040 lines (and Schedule E
  lines per property), a Journal Entries page, a starting budget from average
  spending, and every Net Worth figure opens what's in it.
- Categories stay changeable after reconciling; Budget and Cash Flow drill
  into ledgers; each account in the Chart of Accounts opens its ledger.

## 0.3.0 — 2026-10-12

- First public release.
