# Getting started

Your first day with FOQB: from a new book to transactions categorized and
reconciled. It's written for the people keeping the books. To run your own
copy of FOQB, start with [SELF_HOSTING.md](SELF_HOSTING.md).

## 1. Create a book

Each set of books is an **organization**. When you create one, choose
**Small Business** or **Household**. The two kinds use the same ledger and
bank connections but show different screens. A household starts on a net
worth page with a register and a budget, and a business starts on a
dashboard with customers, vendors and reports ([HOUSEHOLD.md](HOUSEHOLD.md)
has the differences). You can have several books and switch between them
from the header.

Two settings are worth checking before anything is booked:

- **Currency** (Settings → Currency) can't change once anything is booked
  ([CURRENCY.md](CURRENCY.md)).
- **Time zone** (Settings → Time) decides what "today" means for the book.
  A new book takes the time zone of the browser that created it. It can
  be changed later, and the change is noted on the dates it affects
  ([TIMEZONES.md](TIMEZONES.md)).

## 2. Look over the chart of accounts

A new business book starts with six accounts: Cash, Accounts Receivable,
Accounts Payable, Owner's Equity, Revenue and Operating Expenses. Add what
you need under **Chart of Accounts**, such as a separate expense account
for each kind of spending you want to see on reports. Most people don't
need to add bank accounts here, because connecting a bank creates them.

An account's type (asset, liability, equity, income or expense) can only
be changed while it has no transactions.

## 3. Bring in your transactions

- **Connect a bank.** Go to Settings → Bank Connections. You can connect
  through Plaid, or paste a token from SimpleFIN. Each bank account gets an
  account in the books, with up to two years of history from Plaid or 90
  days from SimpleFIN. New transactions keep arriving on their own. The
  opening balance is worked out from the balance the bank reports.
- **Older months from statements.** If you want the books to start earlier
  than the bank feed goes back, import statement PDFs with the statement
  import plugin. [Starting the books from statements](BANK_FEED.md#starting-the-books-from-statements)
  explains the order that works. The start-up assistant (on Reconcile, on
  by default for a new book) helps tidy up where the feed and the
  statements meet.
- **Moving from another app.** On **Bank Transactions**, Import CSV takes
  journal entries, either a Wave export or a CSV with the columns
  `entry_ref, entry_date, memo, account_number, debit, credit`. Customers,
  vendors, items and the chart of accounts have their own Import CSV
  buttons.
- **Other starting balances**, such as a loan or money customers already
  owe you, go in as a journal entry under **Journal Entries**, against
  Owner's Equity.

## 4. Categorize

Transactions from the bank wait under **Needs Review** on the dashboard,
which opens Bank Transactions. Households use the **Register** instead.
Give each transaction a category, split it across several categories, or
mark it as a transfer between your own accounts. FOQB writes the
double-entry bookkeeping for you.

To avoid categorizing the same payee every month, add a **Rule**. Rules
categorize matching transactions as they arrive, and can also split them,
tag them or book them as transfers; **Test rule** shows what one would do
first. You can change a category
later, even after reconciling. The old entry is voided rather than
deleted, so the change stays on record.

[The bank feed](BANK_FEED.md#categorizing) has the details, including
transfers and re-opening a transaction.

## 5. Reconcile every month

When a statement arrives, open **Reconcile**. Pick the account, enter the
statement date and ending balance, and tick what cleared. You're done when
the difference is zero. Bank Balances, on the same page, compares what
each bank reports with what the books say. An account that hasn't been
reconciled for 40 days is tinted as a reminder.

## 6. Invoices and bills (business)

- **Customers**: add a customer, then create an **Invoice**. When the
  customer pays, use **Receive Payment**. Estimates, credit memos and
  recurring invoices are in the same menu.
- **Vendors**: add a vendor, use **Enter Bill** when a bill arrives, and
  **Make Payment** when you pay it.

## 7. Reports

**Financial Reports** has the profit and loss (income statement), the
balance sheet and more, for any dates. Each dashboard card opens the report
it adds up, and report figures open the transactions behind them
([DRILL_DOWN.md](DRILL_DOWN.md)).

## 8. Bring in other people

Under Settings → Members, an owner can add someone by email, as an
**Owner**, an **Accountant** (can edit the books) or a **Viewer** (read
only). FOQB shows a password once: copy it and pass it on yourself,
because there's no email step. An account nobody ever signs in to expires.

## 9. Keep a backup

An owner can download a backup under Settings → Backup: accounts, journal
entries, invoices, bills, customers, vendors and more, as one file.
Attachments such as receipts aren't in it. Download one now and then,
especially before a big change.

## More

- [The bank feed](BANK_FEED.md): history, transfers, reconciling, statements
- [Households](HOUSEHOLD.md): net worth, budget, properties, tax lines
- [Plugins](PLUGINS.md): emailing invoices, receipt scanning, statement
  import and more, turned on per book under Settings → Plugins
- What's new in each release: the version number at the bottom of the menu
