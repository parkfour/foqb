// The /api/v1 description (OpenAPI 3.1), served at /api/v1/openapi.json.
// Kept by hand next to the routes; docs/API.md walks through it.

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const org = { name: "organization_id", in: "query", required: true, schema: { type: "string", format: "uuid" } };
const paging = [
  { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
  { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
];
const q = (name: string, schema: Record<string, unknown> = { type: "string" }, required = false) => ({ name, in: "query", required, schema });
const idem = { name: "Idempotency-Key", in: "header", schema: { type: "string", maxLength: 255 } };
const path = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
// { data, meta? }, with what data is when `item` names a schema.
const data = (item?: string) =>
  item ? { type: "object", properties: { data: ref(item), meta: { type: "object" } }, required: ["data"] } : ref("Data");
const list = (item?: string) =>
  item ? { type: "object", properties: { data: { type: "array", items: ref(item) }, meta: ref("Page") }, required: ["data", "meta"] } : ref("List");
const ok = (description: string, isList = false, item?: string) => ({
  "200": {
    description,
    content: { "application/json": { schema: isList ? list(item) : data(item) } },
  },
  default: { description: "An error", content: { "application/json": { schema: ref("Error") } } },
});
const created = (description: string, item?: string) => ({
  "201": { description, content: { "application/json": { schema: data(item) } } },
  default: { description: "An error", content: { "application/json": { schema: ref("Error") } } },
});
const body = (properties: Record<string, unknown>, required: string[]) => ({
  required: true,
  content: { "application/json": { schema: { type: "object", properties, required } } },
});
const date = { type: "string", format: "date" };
const uuid = { type: "string", format: "uuid" };
const str = { type: "string" };
const num = { type: "number" };
const bool = { type: "boolean" };
const time = { type: "string", format: "date-time" };
const orNull = <T extends { type: string }>(schema: T) => ({ ...schema, type: [schema.type, "null"] });
const array = (items: unknown) => ({ type: "array", items });
// What an answer holds: every field is always there, if only as null.
const record = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties) });

const documentLine = record({
  item_id: orNull(uuid), account_id: uuid, description: orNull(str), quantity: num, unit_price: num, amount: num,
});
const payment = (account: string) =>
  record({
    id: uuid, payment_date: date, amount: num, foreign_amount: orNull(num), exchange_rate: orNull(num),
    [account]: uuid, bank_transaction_id: orNull(uuid),
  });
const balance = {
  total: { ...num, description: "Lines and tax, in the book's currency" },
  balance_due: { ...num, description: "What's left to pay, in the book's currency; 0 once void" },
};

// The records' schemas. tests/db/api-v1-records.test.ts holds the real
// answers to them, field by field.
const records = {
  Me: record({
    id: uuid, email: orNull(str), created_at: time, two_factor: bool,
    token: record({ id: uuid, name: str, scopes: array({ enum: ["read", "write"] }), expires_at: orNull(time) }),
  }),
  Organization: record({
    id: uuid, name: str, workspace_type: str, currency: str, timezone: orNull(str), role: { enum: ["owner", "accountant", "viewer"] },
  }),
  Account: record({
    id: uuid, account_number: str, name: str, type: { enum: ["asset", "liability", "equity", "revenue", "expense"] },
    currency: orNull(str), is_active: bool,
    balance: { ...num, description: "As of as_of, in the book's currency; above zero on the account's usual side" },
    bank_balance: { ...orNull(num), description: "What the bank last reported, for a linked account" },
    bank_balance_at: orNull(time),
  }),
  LedgerLine: record({ entry_id: uuid, entry_date: date, memo: orNull(str), description: orNull(str), debit: num, credit: num }),
  Class: record({ id: uuid, name: str, is_active: bool }),
  Customer: record({ id: uuid, name: str, email: orNull(str), phone: orNull(str), billing_address: orNull(str), is_active: bool }),
  Vendor: record({ id: uuid, name: str, email: orNull(str), phone: orNull(str), address: orNull(str), is_1099: bool, is_active: bool }),
  Item: record({
    id: uuid, name: str, description: orNull(str), income_account_id: uuid, sale_price: orNull(num), track_quantity: bool, is_active: bool,
    on_hand: { ...orNull(num), description: "Null when its quantity isn't tracked" },
  }),
  SalesTaxRate: record({ id: uuid, name: str, rate: num, account_id: orNull(uuid), is_active: bool }),
  Created: record({ id: uuid, journal_entry_id: uuid }),
  Tag: record({ id: uuid, name: str, color: orNull(str) }),
  JournalEntry: record({
    id: uuid, entry_date: date, memo: orNull(str), status: { enum: ["draft", "posted", "void"] }, source: orNull(str), external_id: orNull(str),
    created_at: time,
    journal_lines: array(
      record({
        id: uuid, account_id: uuid, description: orNull(str), debit: num, credit: num, class_id: orNull(uuid),
        foreign_currency: orNull(str), foreign_amount: orNull(num), exchange_rate: orNull(num),
      }),
    ),
    journal_entry_tags: array(record({ tag_id: uuid })),
  }),
  Attachment: record({ id: uuid, file_name: str, content_type: str, size_bytes: { type: "integer" }, created_at: time }),
  BankTransaction: record({
    id: uuid, account_id: orNull(uuid), date, name: str, amount: { ...num, description: "Below zero for money out, in the account's currency" },
    status: { enum: ["unreconciled", "matched", "ignored"] }, journal_entry_id: orNull(uuid), cleared: bool,
  }),
  AddedBankTransaction: record({
    id: uuid, account_id: uuid, date, name: str, amount: num, status: { enum: ["unreconciled", "matched", "ignored"] },
    journal_entry_id: orNull(uuid), cleared: bool, external_id: str,
    added: { ...bool, description: "False when it was there from before, and left as it was" },
  }),
  Invoice: record({
    id: uuid, customer_id: uuid, invoice_number: str, invoice_date: date, due_date: orNull(date), status: str,
    tax_rate: orNull(num), tax_amount: num, currency: orNull(str), exchange_rate: orNull(num), journal_entry_id: orNull(uuid),
    invoice_lines: array(documentLine), invoice_payments: array(payment("deposit_account_id")), ...balance,
  }),
  Bill: record({
    id: uuid, vendor_id: uuid, bill_number: str, bill_date: date, due_date: orNull(date), status: str,
    currency: orNull(str), exchange_rate: orNull(num), journal_entry_id: orNull(uuid),
    bill_lines: array(documentLine), bill_payments: array(payment("payment_account_id")), ...balance,
  }),
  InvoicePayment: record({ id: uuid, invoice_id: uuid, invoice_status: str }),
  BillPayment: record({ id: uuid, bill_id: uuid, bill_status: str }),
};

const documentLines = {
  type: "array",
  minItems: 1,
  items: {
    type: "object",
    properties: { item_id: uuid, account_id: uuid, description: str, quantity: num, unit_price: { ...num, description: "In the book's currency, whatever currency the document is in" } },
    required: ["account_id", "quantity", "unit_price"],
  },
};
const documentCurrency = { class_id: uuid, currency: { type: "string", pattern: "^[A-Z]{3}$" }, exchange_rate: num };

// Lists that all work one way (lib/api/records.ts).
const recordPaths = (at: string, item: string, one: string, fields: Record<string, unknown>, required: string[]) => ({
  [at]: {
    get: { summary: `${item} list, by name`, parameters: [org, q("q"), q("is_active", bool), ...paging], responses: ok("The list", true, item) },
    post: {
      summary: `Add ${one}`,
      parameters: [idem],
      requestBody: body({ organization_id: uuid, ...fields }, ["organization_id", ...required]),
      responses: created("What was added", item),
    },
  },
  [`${at}/{id}`]: {
    get: { summary: `Read ${one}`, parameters: [path("id")], responses: ok("The record", false, item) },
    patch: {
      summary: `Change ${one}: only the fields sent`,
      parameters: [path("id"), idem],
      requestBody: body(fields, []),
      responses: ok("The record as changed", false, item),
    },
  },
});

// Invoices and bills (lib/api/documents.ts).
const documentPaths = (kind: "invoice" | "bill", item: string, account: string) => ({
  [`/${kind}s/{id}`]: { get: { summary: `One ${kind}, with its balance`, parameters: [path("id")], responses: ok(`The ${kind}`, false, item) } },
  [`/${kind}s/{id}/payments`]: {
    post: {
      summary: `Record a payment: amount and ${account}, or bank_transaction_id for one in the bank feed`,
      parameters: [path("id"), idem],
      requestBody: body(
        {
          payment_date: date, amount: num, [account]: uuid, bank_transaction_id: uuid,
          foreign_amount: { ...num, description: `For ${kind}s in another currency, instead of amount` },
          exchange_rate: num,
          fx_account_id: { ...uuid, description: "Where an exchange gain or loss goes" },
        },
        ["payment_date"],
      ),
      responses: created(`The payment and the ${kind}'s status`, `${item}Payment`),
    },
  },
  [`/${kind}s/{id}/void`]: {
    post: { summary: `Void the ${kind} and any payments on it`, parameters: [path("id"), idem], responses: ok("Voided") },
  },
});

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "FOQB API",
    version: "1",
    description:
      "Read and write your books with a personal access token (Settings → API tokens). Every request acts as you: you see and change only what you can in the app.",
  },
  servers: [{ url: "/api/v1" }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "A personal access token, foqb_pat_…" } },
    schemas: {
      Data: { type: "object", properties: { data: {}, meta: { type: "object" } }, required: ["data"] },
      List: {
        type: "object",
        properties: {
          data: { type: "array", items: {} },
          meta: ref("Page"),
        },
        required: ["data", "meta"],
      },
      Page: {
        type: "object",
        properties: { limit: { type: "integer" }, offset: { type: "integer" }, total: { type: "integer" } },
        required: ["limit", "offset", "total"],
      },
      ...records,
      Error: {
        type: "object",
        properties: {
          error: {
            type: "object",
            properties: { code: { type: "string" }, message: { type: "string" }, details: {} },
            required: ["code", "message"],
          },
        },
        required: ["error"],
      },
      Line: {
        type: "object",
        properties: {
          account_id: uuid,
          debit: { type: "number" },
          credit: { type: "number" },
          description: { type: "string" },
          class_id: uuid,
          foreign_currency: { type: "string", pattern: "^[A-Z]{3}$" },
          foreign_amount: { type: "number" },
          exchange_rate: { type: "number" },
        },
        required: ["account_id"],
      },
    },
  },
  paths: {
    "/organizations": { get: { summary: "Your books and your role in each", responses: {
      ...ok("Books"),
      "200": { description: "Books", content: { "application/json": { schema: { type: "object", properties: { data: array(ref("Organization")) }, required: ["data"] } } } },
    } } },
    "/me": { get: { summary: "Who the token belongs to, and the token", responses: ok("You", false, "Me") } },
    "/accounts": { get: { summary: "Chart of accounts", parameters: [org, q("type"), q("is_active", bool), q("as_of", date), ...paging], responses: ok("Accounts", true, "Account") } },
    "/accounts/{id}": { get: { summary: "One account, with its balance", parameters: [path("id"), q("as_of", date)], responses: ok("The account", false, "Account") } },
    "/accounts/{id}/ledger": {
      get: {
        summary: "What was posted to an account, newest first",
        parameters: [path("id"), q("start", date), q("end", date), ...paging],
        responses: ok("Lines", true, "LedgerLine"),
      },
    },
    "/journal-entries": {
      get: {
        summary: "Journal entries, newest first",
        parameters: [org, q("from", date), q("to", date), q("status"), q("tag_id", uuid), ...paging],
        responses: ok("Entries", true, "JournalEntry"),
      },
      post: {
        summary: "Post a balanced journal entry",
        parameters: [idem],
        requestBody: body(
          { organization_id: uuid, entry_date: date, memo: { type: "string" }, lines: { type: "array", items: ref("Line"), minItems: 2 } },
          ["organization_id", "entry_date", "lines"],
        ),
        responses: created("The entry", "JournalEntry"),
      },
    },
    "/journal-entries/{id}": { get: { summary: "One journal entry", parameters: [path("id")], responses: ok("The entry", false, "JournalEntry") } },
    "/journal-entries/{id}/void": {
      post: { summary: "Void a posted entry (not one booked from the bank feed)", parameters: [path("id"), idem], responses: ok("Voided") },
    },
    "/journal-entries/{id}/attachments": {
      get: { summary: "Attachments on a journal entry", parameters: [path("id")], responses: {
          ...ok("Attachment metadata"),
          "200": { description: "Attachment metadata", content: { "application/json": { schema: { type: "object", properties: { data: array(ref("Attachment")) }, required: ["data"] } } } },
        } },
      post: {
        summary: "Attach a PDF or photo to a journal entry (up to 4 MB). Idempotency-Key is not supported",
        parameters: [path("id")],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: { type: "object", properties: { file: { type: "string", format: "binary" } }, required: ["file"] },
            },
          },
        },
        responses: created("The attachment", "Attachment"),
      },
    },
    "/attachments/{id}": {
      get: {
        summary: "Download an attachment (?download for attachment disposition)",
        parameters: [path("id"), q("download", { type: "string" })],
        responses: {
          "200": { description: "The file", content: { "*/*": { schema: { type: "string", format: "binary" } } } },
          default: { description: "An error", content: { "application/json": { schema: ref("Error") } } },
        },
      },
      delete: { summary: "Delete an attachment", parameters: [path("id")], responses: ok("Deleted") },
    },
    "/bank-transactions": {
      get: {
        summary: "Bank feed rows",
        parameters: [org, q("status", { enum: ["unreconciled", "matched", "ignored"] }), q("account_id", uuid), q("from", date), q("to", date), ...paging],
        responses: ok("Rows", true, "BankTransaction"),
      },
      post: {
        summary: "Add bank transactions to an account, for a book whose bank isn't connected. One sent again (by external_id) isn't added again",
        parameters: [idem],
        requestBody: body(
          {
            organization_id: uuid,
            account_id: uuid,
            transactions: {
              type: "array",
              minItems: 1,
              maxItems: 200,
              items: {
                type: "object",
                properties: {
                  external_id: { type: "string", maxLength: 255, description: "Your own id for it, never reused in the account" },
                  date,
                  name: { type: "string", maxLength: 255 },
                  amount: { ...num, description: "Below zero for money out, a card's purchases included" },
                },
                required: ["external_id", "date", "name", "amount"],
              },
            },
          },
          ["organization_id", "account_id", "transactions"],
        ),
        responses: {
          ...created("The transactions as they are now, some booked by the book's rules"),
          "201": {
            description: "The transactions as they are now, some booked by the book's rules",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: array(ref("AddedBankTransaction")),
                    meta: record({ added: { type: "integer" }, already_there: { type: "integer" } }),
                  },
                  required: ["data", "meta"],
                },
              },
            },
          },
        },
      },
    },
    "/bank-transactions/{id}": {
      get: { summary: "One bank transaction", parameters: [path("id")], responses: ok("The transaction", false, "BankTransaction") },
      delete: { summary: "Delete an ignored bank transaction", parameters: [path("id"), idem], responses: ok("Deleted") },
    },
    "/bank-transactions/{id}/categorize": {
      post: {
        summary: "Categorize or split an unreconciled bank transaction, or recategorize a matched one",
        parameters: [path("id"), idem],
        requestBody: body(
          {
            account_id: uuid,
            class_id: uuid,
            memo: { type: "string" },
            splits: {
              type: "array",
              items: {
                type: "object",
                properties: { account_id: uuid, amount: { type: "number" }, memo: { type: "string" }, class_id: uuid },
                required: ["account_id", "amount"],
              },
            },
            tag_ids: { type: "array", items: uuid },
            exchange_rate: { type: "number", description: "For an account in another currency: the book's currency per unit of it" },
          },
          [],
        ),
        responses: ok("The updated bank transaction", false, "BankTransaction"),
      },
    },
    "/bank-transactions/{id}/ignore": {
      post: { summary: "Ignore an unreconciled bank transaction", parameters: [path("id"), idem], responses: ok("Ignored") },
    },
    "/bank-transactions/{id}/reopen": {
      post: { summary: "Re-open a categorized or ignored bank transaction", parameters: [path("id"), idem], responses: ok("Re-opened") },
    },
    "/tags": {
      get: { summary: "Tags", parameters: [org, ...paging], responses: ok("Tags", true, "Tag") },
      post: {
        summary: "Make a tag",
        parameters: [idem],
        requestBody: body({ organization_id: uuid, name: { type: "string", maxLength: 50 }, color: { type: "string" } }, ["organization_id", "name"]),
        responses: created("The tag", "Tag"),
      },
    },
    "/rules": { get: { summary: "Rule groups with their rules", parameters: [org], responses: ok("Rule groups") } },
    "/rules/test": {
      post: {
        summary: "What a rule (or all of them) would do to the bank feed; changes nothing",
        requestBody: body(
          {
            organization_id: uuid,
            rule: { type: "object", description: "A rule not yet saved: name, strict, triggers[], actions[]" },
            rule_id: uuid,
            start: date,
            end: date,
            bank_account_id: uuid,
            include_categorized: { type: "boolean" },
          },
          ["organization_id"],
        ),
        responses: ok("Rows and what would change"),
      },
    },
    "/budgets/{yearMonth}": { get: { summary: "A month's budget against spending", parameters: [path("yearMonth"), org], responses: ok("The month") } },
    "/piggy-banks": {
      get: { summary: "Savings goals", parameters: [org], responses: ok("Goals") },
      post: {
        summary: "Make a savings goal",
        parameters: [idem],
        requestBody: body(
          { organization_id: uuid, account_id: uuid, name: { type: "string" }, target_amount: { type: "number" }, target_date: date },
          ["organization_id", "account_id", "name"],
        ),
        responses: created("The goal"),
      },
    },
    "/piggy-banks/{id}/events": {
      post: {
        summary: "Set money aside (positive) or take it out (negative)",
        parameters: [path("id"), idem],
        requestBody: body({ amount: { type: "number" }, event_date: date, notes: { type: "string" } }, ["amount", "event_date"]),
        responses: created("The event"),
      },
    },
    "/reports/{name}": {
      get: {
        summary: "income-statement (start, end, tag_id?), balance-sheet (as_of), trial-balance (as_of), net-worth (as_of?, history?) or income-summary (start, end, tag_id?: income less expenses, not a statement of cash flows)",
        parameters: [
          path("name"),
          org,
          q("start", date),
          q("end", date),
          q("as_of", date),
          q("tag_id", uuid),
          q("history", { type: "boolean" }),
        ],
        responses: ok("Report data"),
      },
    },
    "/invoices": {
      get: { summary: "Invoices with lines and payments", parameters: [org, q("status"), q("customer_id", uuid), ...paging], responses: ok("Invoices", true, "Invoice") },
      post: { 
        summary: "Make and post an invoice",
        parameters: [idem],
        requestBody: body(
          {
            organization_id: uuid, customer_id: uuid, invoice_number: str, invoice_date: date, due_date: date,
            tax_rate: { ...num, description: "Percent; ignored with tax_rate_ids" }, tax_rate_ids: array(uuid),
            lines: documentLines, ...documentCurrency,
          },
          ["organization_id", "customer_id", "invoice_number", "invoice_date", "lines"],
        ),
        responses: created("The invoice's id and its journal entry's", "Created"),
      },
    },
    "/bills": {
      get: { summary: "Bills with lines and payments", parameters: [org, q("status"), q("vendor_id", uuid), ...paging], responses: ok("Bills", true, "Bill") },
      post: { 
        summary: "Make and post a bill",
        parameters: [idem],
        requestBody: body(
          { organization_id: uuid, vendor_id: uuid, bill_number: str, bill_date: date, due_date: date, lines: documentLines, ...documentCurrency },
          ["organization_id", "vendor_id", "bill_number", "bill_date", "lines"],
        ),
        responses: created("The bill's id and its journal entry's", "Created"),
      },
    },
    ...documentPaths("invoice", "Invoice", "deposit_account_id"),
    ...documentPaths("bill", "Bill", "payment_account_id"),
    ...recordPaths("/classes", "Class", "a class", { name: str, is_active: bool }, ["name"]),
    ...recordPaths("/customers", "Customer", "a customer", { name: str, email: orNull(str), phone: orNull(str), billing_address: orNull(str), is_active: bool }, ["name"]),
    ...recordPaths("/vendors", "Vendor", "a vendor", { name: str, email: orNull(str), phone: orNull(str), address: orNull(str), is_1099: bool, is_active: bool }, ["name"]),
    ...recordPaths(
      "/items",
      "Item",
      "an item",
      { name: str, description: orNull(str), income_account_id: uuid, sale_price: orNull(num), is_active: bool },
      ["name", "income_account_id"],
    ),
    "/sales-tax-rates": {
      get: { summary: "Sales tax rates, for an invoice's tax_rate_ids", parameters: [org, q("q"), q("is_active", bool), ...paging], responses: ok("Rates", true, "SalesTaxRate") },
    },
  },
} as const;
