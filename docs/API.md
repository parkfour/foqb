# Public API (`/api/v1`)

Read and write your books from scripts, spreadsheets and other apps. The
API acts as you: a request sees and changes exactly what you could in the
app, in every book you belong to, as your role there allows (owners and
accountants write, viewers read). It is described for tools at
[`/api/v1/openapi.json`](../app/api/v1/openapi.json/route.ts) (OpenAPI 3.1).

## Turning it on

The instance needs `SUPABASE_JWT_SECRET`, the project's HS256 JWT secret.
Without it every `/api/v1` request answers `503 api_not_configured`; the
rest of the app is unaffected.

- **Hosted Supabase:** Project Settings → **JWT Keys** → **Legacy JWT
  Secret** (older dashboards: Project Settings → API → JWT Settings). Copy
  it into the app's environment (Vercel: Project → Settings → Environment
  Variables, Production) and redeploy. Only copy it; don't regenerate it,
  which would replace the anon and service-role keys too.
- **Self-hosted (Docker):** nothing to do: `docker/compose.yml` passes the
  stack's own `JWT_SECRET`.

The API signs each request's session with this secret, so the database has
to still accept HS256 tokens signed with it. A project moved to Supabase's
asymmetric JWT signing keys does as long as the legacy secret isn't
revoked; once it is, API requests get 401 from the database. Treat the
secret like the service-role key: it can sign a session for any user.

## Tokens

**Settings → API tokens** makes a personal access token: a name, what it can
do (**read** for GET, **write** for everything else) and when it expires (30
or 90 days, a year, or never). The token (`foqb_pat_…`) is shown once; only
its SHA-256 hash is kept. Revoke it there at any time. If you have a second
factor, making a token asks for it; the token then stands in for it.
Turning a second factor on revokes the tokens you had, since they were made
without it: make new ones afterwards.

A token reaches every book you belong to. For one that can only see one
book, make a separate sign-in, invite it to that book (as a viewer, if
reading is enough), and make the token there.

```sh
curl -H "Authorization: Bearer foqb_pat_…" https://your.foqb/api/v1/organizations
```

Each token may make 120 requests a minute (`429 rate_limited` past that).

How it works: the token is looked up by its hash, then the request runs
through the database as you, with a five-minute session signed for your
user (`role: authenticated`), so row-level security applies exactly as in
the app. The server's own key (service role) is never used for the request
(`lib/api/auth.ts`), except by `GET /me`, which needs it to read your own
sign-in record.

## Requests and answers

- Book-level endpoints take `organization_id` (a query parameter, or a body
  field on POST); get your books' ids from `GET /organizations`.
- Success: `{ "data": …, "meta": { … } }`. Lists take `limit` (1–200,
  default 50) and `offset`, and `meta` gives `limit`, `offset` and `total`.
- Failure: `{ "error": { "code": "…", "message": "…", "details": … } }` with
  the HTTP status: 400 `invalid_request` or `rejected` (a rule the books
  enforce, such as a locked period or an unbalanced entry, with its
  message), 401, 403 `forbidden` / `insufficient_scope`, 404, 409 (the wrong
  state for that, or `already_exists`), 422, 429,
  503.
- Writes may send `Idempotency-Key: <anything unique>`. Sending the same
  request again with the same key within a day returns the first answer
  (with `Idempotent-Replayed: true`) instead of doing it twice; the same key
  with a different request is `422 idempotency_key_reused`. After a 5xx the
  key is free again, so the request can be retried with it; check first
  that nothing was booked. Attachment uploads don't take a key: before
  retrying one, list the entry's attachments.

## Endpoints

| Method and path | What |
| --- | --- |
| `GET /organizations` | Your books, with your role in each |
| `GET /me` | Who the token belongs to (`email`, whether two-factor is on) and the token's own name, scopes and expiry |
| `GET /accounts` | Chart of accounts (`type`, `is_active`) with each `balance` as of `as_of` (today), in the book's currency; `bank_balance` is what a linked bank last reported |
| `GET /accounts/{id}`, `GET /accounts/{id}/ledger` | One account; what was posted to it, newest first (`start`, `end`) |
| `GET /journal-entries` | Entries, newest first (`from`, `to`, `status`, `tag_id`) |
| `POST /journal-entries` | Post a balanced entry: `entry_date`, `memo`, `lines[]` of `account_id` with `debit` or `credit`, optional `description`, `class_id`, `foreign_currency` + `foreign_amount` + `exchange_rate` |
| `GET /journal-entries/{id}` | One entry with its lines and tags |
| `POST /journal-entries/{id}/void` | Void a posted entry (not one booked from the bank feed: re-open it with `/bank-transactions/{id}/reopen`) |
| `GET /journal-entries/{id}/attachments`, `POST /journal-entries/{id}/attachments` | List attachments on an entry, or attach a PDF or photo (`multipart/form-data` with field `file`, up to 4 MB) |
| `GET /attachments/{id}`, `DELETE /attachments/{id}` | Download an attachment (`?download` for attachment disposition) or delete it |
| `GET /bank-transactions`, `GET /bank-transactions/{id}` | Bank feed rows (`status`, `account_id`, `from`, `to`); one |
| `POST /bank-transactions` | Add up to 200 to an account, for a bank that isn't connected (below) |
| `DELETE /bank-transactions/{id}` | Delete one that's ignored |
| `POST /bank-transactions/{id}/categorize` | Categorize (`account_id`, optional `class_id`, `memo`) or split (`splits[]`) an unreconciled row; optional `tag_ids[]`, and `exchange_rate` for an account in another currency. On a matched row only `account_id` and `tag_ids[]` (added to the ones it has); re-open it to change the rest (attachments come along when it's booked again; tags don't) |
| `POST /bank-transactions/{id}/ignore` | Ignore an unreconciled bank transaction |
| `POST /bank-transactions/{id}/reopen` | Return a categorized or ignored bank transaction to unreconciled |
| `GET /tags`, `POST /tags` | Tags; make one with `name`, `color` |
| `GET /rules` | Rule groups with their rules, conditions and actions |
| `POST /rules/test` | What a rule would do to the bank feed, changing nothing: `rule` (one not saved: `name`, `strict`, `triggers`, `actions`), `rule_id`, or neither for all; `start`, `end`, `bank_account_id`, `include_categorized` |
| `GET /budgets/{YYYY-MM}` | The month's budget against spending |
| `GET /piggy-banks`, `POST /piggy-banks` | Savings goals; make one with `account_id`, `name`, `target_amount`, `target_date` |
| `POST /piggy-banks/{id}/events` | Set money aside (`amount` above zero) or take it out (below), with `event_date` |
| `GET /reports/income-statement` | `start`, `end`, optional `tag_id` |
| `GET /reports/balance-sheet`, `GET /reports/trial-balance` | `as_of` |
| `GET /reports/net-worth` | Optional `as_of` (today in the book's timezone unless given; not later), optional `history=true` |
| `GET /reports/income-summary` | `start`, `end`, optional `tag_id`; total `income`, `expenses`, `net` and the categories, as the household Cash Flow page shows. Not the Statement of Cash Flows: in a business book, unpaid invoices and bills count |
| `GET /classes`, `GET /customers`, `GET /vendors`, `GET /items` | By name; `q` searches the name, `is_active=true` leaves out the ones set aside |
| `POST` to any of those | Add one: `name`, plus `email`, `phone` and `billing_address` (customers) or `address` and `is_1099` (vendors); `income_account_id`, `description`, `sale_price` (items) |
| `GET /customers/{id}`, `PATCH /customers/{id}` and the same for classes, vendors, items | Read one, or change only the fields sent. Nothing is deleted: `is_active: false` sets one aside. An item's stock is set up in the app; `on_hand` is read only |
| `GET /sales-tax-rates` | For an invoice's `tax_rate_ids` |
| `GET /invoices`, `POST /invoices` | Invoices with lines, payments, `total` and `balance_due` (`status`, `customer_id`); make one as New Invoice does (`customer_id`, `invoice_number`, `invoice_date`, `lines[]`, …, optional `currency` + `exchange_rate`) |
| `GET /bills`, `POST /bills` | The same for bills (`vendor_id`) |
| `GET /invoices/{id}`, `GET /bills/{id}` | One, the same way |
| `POST /invoices/{id}/payments`, `POST /bills/{id}/payments` | Record a payment: `payment_date`, and either `amount` with `deposit_account_id` (invoice) or `payment_account_id` (bill), or `bank_transaction_id` for one waiting in the bank feed, which brings its own amount and account. In another currency: `foreign_amount` instead of `amount`, `exchange_rate`, and `fx_account_id` for the gain or loss |
| `POST /invoices/{id}/void`, `POST /bills/{id}/void` | Void it with any payments on it; their bank transactions go back to the feed |

An invoice or bill in another currency (`currency` + `exchange_rate`) still has
its `unit_price`s, `total` and `balance_due` in the book's currency
([CURRENCY.md](CURRENCY.md)).

Example: post an entry once, however often it's retried.

```sh
curl -X POST https://your.foqb/api/v1/journal-entries \
  -H "Authorization: Bearer foqb_pat_…" -H "Idempotency-Key: rent-2026-03" \
  -H "Content-Type: application/json" \
  -d '{"organization_id":"…","entry_date":"2026-03-01","memo":"Rent",
       "lines":[{"account_id":"…","debit":1800},{"account_id":"…","credit":1800}]}'
```

Example: bring in bank transactions yourself, with no Plaid or SimpleFIN. They
go through the book's rules and transfer matching like any bank feed, and wait
to be categorized if nothing matches.

```sh
curl -X POST https://your.foqb/api/v1/bank-transactions \
  -H "Authorization: Bearer foqb_pat_…" -H "Content-Type: application/json" \
  -d '{"organization_id":"…","account_id":"…","transactions":[
       {"external_id":"2026-03-02-0001","date":"2026-03-02","name":"GROCER","amount":-52.5}]}'
```

`external_id` is your own id for the transaction. Sending it again changes
nothing and answers `"added": false`, so a script can send the same days twice.
So does one the account already has from a statement or a past bank connection:
the same day and amount. Money out is below zero, on a card too. An account a
bank connection is filling answers 409 `bank_connected`. To be rid of a
transaction for good, ignore it rather than delete it: a deleted one is added
again the next time it's sent.

Example: sort a bank transaction and keep its receipt. The answer to the
first request has the `journal_entry_id` the second one needs. Split amounts
are always above zero, whichever way the money went, and add up to the
transaction.

```sh
curl -X POST https://your.foqb/api/v1/bank-transactions/$TRANSACTION/categorize \
  -H "Authorization: Bearer foqb_pat_…" -H "Content-Type: application/json" \
  -d '{"splits":[{"account_id":"…","amount":40},{"account_id":"…","amount":12.5,"memo":"Gift"}]}'

curl -X POST https://your.foqb/api/v1/journal-entries/$ENTRY/attachments \
  -H "Authorization: Bearer foqb_pat_…" -F "file=@receipt.jpg"
```

The entry id changes when the transaction's category does, so read it again
from the transaction rather than keeping it.

To book a transfer, categorize the transaction to the other account.

Not yet in the API: editing or deleting rules, changing budgets, sending an
invoice, estimates, and credit memos (use the app).
