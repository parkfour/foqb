# Household workspaces

An organization can be a **household** instead of a business. It uses the
same double-entry ledger, bank connections, roles and row-level security as a
business; only the screens differ. You can belong to both kinds and switch
between them from the header. For how it compares with other personal
finance software, see [HOUSEHOLD_COMPARISON.md](HOUSEHOLD_COMPARISON.md).

Nobody has to know double-entry to use it. In the register, a bank
transaction gets a category (an expense or income account) from a dropdown,
and FOQB books the bank side against it; splits and transfers work the same
way. Debits and credits only show up in the chart of accounts and journal
entries, for whoever keeps the books.

Choose the kind when you create the organization ("Small Business" or
"Household"). It's stored in `organizations.workspace_type`.

![Creating an organization, with Household chosen](screenshots/household-create.jpg)

To try it with sample data, create a household and run
`scripts/seed-sample-household.sql` on it (instructions at the top of the
file): three months of a family's paychecks, bills and card spending, a bank
feed, two properties, budgets and net worth history. The screenshots here
come from it.

| | Business | Household |
|---|---|---|
| Home page | Business dashboard | Net worth |
| Menu | Transactions, reconcile, customers, vendors, chart of accounts, journal entries, items, fixed assets, reports… | Register, bank transactions, reconcile, budget, properties & assets, cash flow, chart of accounts, journal entries, rules, audit log, and any enabled plugin's pages |

The business pages still work in a household if you go to them directly; the
menu just leaves them out.

## Net worth (`/`)

![Net worth: totals, the 30-day change, and the history chart](screenshots/household-net-worth.jpg)

- **Account balances** come from `get_balance_sheet`, the same database
  function the balance sheet report uses, so every posted entry counts.
- **Buckets** are picked from the account's name, since the chart of accounts
  only knows asset and liability: cash (cash, checking, savings, money
  market, or a number starting `10`), investments (brokerage, IRA, 401k, 403b, 457b, HSA,
  stock…), real estate (home, house, property…), and everything else under
  "Other Assets", alongside the other assets listed on Properties & Assets. Debts split into mortgages, credit cards, loans and
  other. An account with a bank feed (linked through Plaid, or with
  imported transactions) whose name doesn't say counts as cash, or as a
  credit card if it's owed (`has_bank_feed` in
  `supabase/migrations/20260101000062_has_bank_feed.sql`).
- **Every figure opens what's in it**: each tile, section heading and row
  lists the accounts and properties behind it, each linked to its ledger
  or to Properties.
- **Properties** (below) are added at their estimated value, from their
  purchase date on.
- **Business equity**: if you own business organizations in FOQB, their book
  equity (assets − liabilities) is listed, and you can tick "Include in Net
  Worth". Each business counts in full, not by your ownership share. One
  kept in another currency is listed but left out, unless the
  exchange-rates plugin ([PLUGINS.md](PLUGINS.md#exchange-rates)) can
  give a rate: then it's added at that rate, marked "≈", as an estimate
  that isn't recorded anywhere. A business a Site Admin has suspended is
  never counted. If it was suspended before its books were closed (its
  period lock date), it isn't listed at all. If it was suspended after, it's
  listed greyed out, with what was booked after the close: how many
  entries, and how much they changed its equity.
- **History**: the chart and the 30-day change are worked out from the
  books (`get_net_worth_series`): a point for every day of the last six
  months (1M, 6M) and for each month-end back to the first entry (1Y,
  All-time). Properties count at today's estimated value from their
  purchase date on. Holdings entered as trades count at the latest price
  on or before each date, as today's figure does; an investment account
  without trades moves only where a statement is booked, so its daily
  points step at statement ends. Household figures only, without business
  equity.

![Assets and debts by kind, and the equity of a business the household owns](screenshots/household-net-worth-breakdown.jpg)

## Register (`/register`)

A checkbook-style list of the bank feed's transactions, newest first: the
latest 1,000 with "Load older" for more, or one account's whole history
when you pick an account. It draws 200 rows at a time, with "Show more"
for the rest; search, filters and running balances cover every row loaded.

![The register: categorized and uncategorized transactions, cleared and pending](screenshots/household-register.jpg)

- **Status**: click to mark a transaction cleared (`C`) or not (`P`). `R`
  means a bank reconciliation covers it; that's set by reconciling, not here.
- **Category**: an uncategorized transaction can be booked to an account from
  the dropdown, or split across several (below). "+ New account…" at the end
  of the list creates one on the spot. After categorizing, the register
  offers a payee rule ("contains …") that also books the matching
  uncategorized rows.
- **Changing it**: a categorized transaction's category stays a dropdown,
  even once reconciled; the bank side and its reconciliation are kept.
  "Re-open" sends it back to be categorized or split again, unless it's
  reconciled or otherwise locked. The eye button ignores an uncategorized
  transaction, a duplicate say: it shows "Ignored", stays out of the
  running balance, and "Re-open" brings it back. See
  [BANK_FEED.md](BANK_FEED.md#categorizing).
- **Transfers**: money moving between two of your linked accounts, such as
  paying the card from checking, offers "Transfer to …", booking both sides
  as one entry. "Book all N matched transfers" books every pair waiting. See
  [BANK_FEED.md](BANK_FEED.md).
- **Running total**: once you pick a single account, the running total of the
  transactions listed. It starts from the first one shown, so it matches your
  bank balance only if the list goes back to the account's start.

## Split transactions

One bank charge booked to several accounts, such as a store run that was part
groceries and part household supplies. Every line needs an account and an
amount above zero, and the lines must add up to the transaction exactly. It
posts one balanced journal entry through `post_journal_entry`. When the
book has classes, each line can take one. On an account kept in another
currency, the amounts and totals are in that currency.

![Splitting a store charge between groceries and household supplies](screenshots/household-split.jpg)

## Budget (`/budget`)

A planned amount per expense account per month (`monthly_budgets`), against
what was spent: debits less credits to that account in posted entries that
month, from `get_income_statement`. Over 80% shows a warning, over 100% shows
over budget. "Copy Last Month" carries last month's amounts forward. Each
category opens its ledger for the month.

**Roll over** on a category carries what's left of its budget into the
next month, or what was overspent out of it, for sinking funds: car
repairs, holidays, gifts. A rollover category's month shows its own
budget plus what was carried over. What's carried is every earlier month's
budget for it, less everything spent on it since its first budgeted month,
so changing an old month's budget changes what's carried today.

**To assign** is zero-based budgeting: the income since the first month
anything was budgeted, less every budget through this month. Budget until
it's zero and every dollar has a job; below zero, more was budgeted than
came in. **Make every category an envelope** turns on roll over for all of
them, so each one carries its balance forward. The start-up assistant plugin can
start a budget from your average spending ([PLUGINS.md](PLUGINS.md#start-up-assistant)).

**Move money between envelopes** takes budgeted money from one category
and gives it to another for the month, in one step (both change or
neither); a category can't give more than it has budgeted.

**Bills this month** (on the current month, and on Cash Flow) lists the
expected bills (`expected_bills`) due this month: paid when the bank feed
shows money out with the bill's words in the description, an amount in its
range, within a week of the due date (from the bill's account, if it has
one); expected, or "not seen yet" once the date has passed. Under it, the
money in bank-linked asset accounts today less the bills still to pay is
the projected month-end balance (income still to come isn't counted). A
bill is made from a charge on Recurring Charges (`/subscriptions`) with
**Expect this bill**: the merchant's words, its usual amount give or take
a fifth, on its rhythm.

![September's budget: spending against plan, with two categories over](screenshots/household-budget.jpg)

## Savings goals (`/piggy-banks`)

Money set aside in an asset account for something: a car, an emergency
fund, a holiday. A goal has an account, an optional target and date, and
a history of money set aside and taken out; it can't hold less than
nothing. Goals are earmarks only: nothing is posted, and the account's
balance is unchanged. Each account shows its balance, what's set aside
and what's free. Active goals and their progress also show on Net Worth
and the Budget.

## Cash flow (`/cash-flow`)

This month so far: income and spending by account, and the difference (what
the household saved). Like the budget, it counts posted entries, so a
transaction still uncategorized in the register isn't in it yet. Each
category opens its ledger for the period.

![Cash flow for the month to date](screenshots/household-cash-flow.jpg)

## Properties (`/properties`)

Your home and other property, at the value you give them. Update a value
whenever you have a new estimate (an appraisal, a tax assessment, a listing
site). Properties sit outside the ledger: they're added to net worth directly
and no journal entries are made, so don't also record the same property as an
asset account.

**Other assets** are listed the same way below them: anything else of value
you want in net worth (collectibles, jewelry, art, a vehicle), with a value
and, if you like, what it cost and when you got it. They count under
"Other Assets" on the Net Worth page. They have no address, aren't valued by
the Property values plugin, and aren't offered as a Schedule E property.

![Two properties, their purchase prices and current estimates](screenshots/household-properties.jpg)

With the mortgage notes plugin, mortgages you hold as the lender are
listed here too ([PLUGINS.md](PLUGINS.md#mortgage-notes)).

Values are entered by hand. The Property values plugin shows, beside them,
each property's purchase price moved with FHFA's house price index for its
area (a free FRED key), RentCast's estimate from nearby sales (a RentCast
key), and a Zillow estimate where the instance subscribes to a
property-data API, and can replace the estimated values with one of them
weekly ([PLUGINS.md](PLUGINS.md#property-values)). Scraping
Zillow, Redfin and similar sites directly is against their terms.

## Chart of accounts and journal entries

Each account in the Chart of Accounts (`/accounts`) opens its ledger:
every entry, with a running balance. Journal Entries (`/journal`) lists
every entry, newest first, 50 a page, with a memo search; one can be
voided there, except an entry from the bank feed, which is re-opened in
the register instead.
It's also where a household makes a manual journal entry (a correction,
a move between two accounts with no bank feed): pick the accounts and
amounts, and debits must equal credits.

**Recurring Entries** (`/journal/recurring`) repeat one: weekly, every two
weeks, twice a month (the first date and fifteen days on: the 1st and
16th, or the 15th and 30th), monthly, quarterly or yearly, until an end
date if it has one. A monthly entry on the 31st falls on the last day of
shorter months. When it's due (in the book's time zone), the hourly job
posts it, or leaves it as a draft to look over if it isn't set to post;
"Generate now" does the next one straight away. A date is never posted
twice.

## Between your books (`/between-books`)

When one event touches two of your books, post it once and FOQB books both
sides in the same transaction (or neither, if one can't be posted). You
need to be an owner or accountant in both, and both must keep the same
currency.

- **A business expense on a personal card.** In the household: owed by
  the business (an asset), paid from the card. In the business: the
  expense, owed to the owner (a liability) or the owner's contribution.
  When the business pays you back, record that as money moved from the
  business to the household, against those two accounts.
- **An owner's draw, or money put into a business.** Money moved from one
  book to the other: what it was in each (owner's draw, investment in the
  business, owner's contribution) and the bank account on each side.
- **Already in the bank feed?** Pick the waiting transaction on either
  side and it's booked by this entry instead of being categorized
  separately.

Each entry's page says where the other side is and opens it in that book.
Voiding one side doesn't void the other, and an organization backup only
carries its own side.

## Tax lines

Settings → Tax form "Form 1040 with Schedules 1, B, C, D and E
(individual)" lets each account in the Chart of Accounts be tagged with a
line from those forms, the way a business book tags Schedule C lines. An
account on a Schedule E line also picks which of the book's properties it
belongs to, so each rental gets its own column. The Tax Line report
(`/reports?report=tax-line-items`; the household menu has no Reports entry) totals
each line, per property for Schedule E, and opens the accounts behind it.

## Investments

**Investments** (in the menu) keeps what's in each brokerage or retirement
account: record each buy and sell (shares, price, fees), and set prices or
press **Update prices** with the Security prices plugin on (Stooq's daily
closes; only the symbols are sent). It shows each holding's value, cost
and gain, at average cost.

The account's ledger balance stays what was paid; net worth counts an
account with holdings at market value instead. A trade can also be booked:
a buy moves cash into the account at cost, a sell moves the average cost
out and the difference to the gain or loss account you pick. Leave it
unbooked when the bank feed already brought the cash in.

Holdings aren't imported: Plaid's Investments product is separate from the
Transactions product the feed uses, approved and charged separately.

## Backups

The organization backup (Settings) includes properties, budgets, the net
worth history, the register's cleared marks, accounts' properties and the
plugins' data, and restoring puts them all back. Attachments aren't in it yet; the database backup has
them ([BANK_FEED.md](BANK_FEED.md#receipts-and-attachments)).
