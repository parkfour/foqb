# Book currency

Each organization ("book") keeps all its amounts in one currency, USD unless
set otherwise. Amounts show with that currency's symbol and decimals: none
for KRW or JPY, for example.

An owner sets it under **Settings → Currency** while the book is empty. Once
anything has been booked or imported, the currency can't change: it would
relabel every amount without converting any.

## Accounts in another currency

Inside a book, a bank account, card or loan can be kept in another
currency: give it one when you add it (assets and liabilities only). Each
journal line on it says how much of that currency moved and at what rate;
the debit or credit is the book-currency amount, so every report still adds
up in the book's currency. **Reports → Foreign Currency Balances** shows
each such account's balance in its own currency and what the books carry it
at, and books a revaluation to a rate you give (or the exchange-rates
plugin's quote) against an exchange gain or loss account.

A bank feed or statement import on such an account brings its rows in in
the account's own currency, each with the rate it will be booked at (the
book's currency per unit of the account's): the exchange-rates plugin's
quote when it has one. On **Bank Transactions** each such row shows its
amount in both currencies, and its rate can be set (when there was no
quote) or changed until it's booked. Categorizing, splitting, rules and
transfers then book it like any other row: the bank line keeps its amount
in the account's currency, and every amount is converted at the row's rate.
A row with no rate can't be booked until it has one. Through the
[API](API.md), `exchange_rate` on the categorize request sets it.

## Foreign amounts on other lines

A line on an account in the book's own currency can also say what it was in
another currency, for the record: a €42.00 dinner on a dollar card at 1.08
shows on the journal entry as `€42.00 @ 1.08 → $45.36`
(`journal_lines.foreign_currency`, with `foreign_amount` and
`exchange_rate`). Only the debit or credit counts; the foreign figures are
notes. A line on an account kept in another currency is always in that
currency.

## Exchange rates kept

A rate for a past day (an invoice's date, a payment's) is looked up once
from the exchange-rates plugin's European Central Bank history (Frankfurter)
and kept in `exchange_rates`, shared by every book: a weekend or holiday
gets the last working day's rate. **Look up the rate** on the invoice and
bill forms uses it; with no plugin or no rate, type the rate in.

## Invoices and bills in another currency

An invoice or bill can be in another currency: open **In another currency**
on its form, give the code and the rate on its date. Its amounts are still
entered and kept in the book's currency (so receivables, payables and every
report are unchanged); the invoice shows its total and balance in the other
currency too, at that rate, and the bills list shows each bill's total in
it.

Paying one (Receive Payment, Make Payment) asks for the amount in its
currency, the rate on the day (unless it's matched to a bank transaction,
whose amount is what came in or went out) and an exchange gain or loss
account. Receivables or payables move by that amount at the document's
rate, or by everything left when the payment settles it; the difference
from what came in or went out is booked to the gain or loss account as a
realized gain or loss. A payment in another currency goes to or from an
account in the book's currency; one kept in the invoice's currency isn't
supported yet. The amounts on the PDF are in the book's currency.

## Between books

Nothing converts between books. Keep money held in another country in a book
of its own, in that country's currency, and record what moves between books
in each book at the amount it shows there. A household's net worth adds in
the equity of its owner's businesses only when they're kept in the same
currency as the household.

Tax lines, Schedules and Form 1040 are US forms, and their reports show
whatever the book's currency is; they don't convert to dollars.
