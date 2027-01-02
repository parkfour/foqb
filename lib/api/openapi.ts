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
const ok = (description: string, list = false) => ({
  "200": {
    description,
    content: { "application/json": { schema: list ? ref("List") : ref("Data") } },
  },
  default: { description: "An error", content: { "application/json": { schema: ref("Error") } } },
});
const created = (description: string) => ({
  "201": { description, content: { "application/json": { schema: ref("Data") } } },
  default: { description: "An error", content: { "application/json": { schema: ref("Error") } } },
});
const body = (properties: Record<string, unknown>, required: string[]) => ({
  required: true,
  content: { "application/json": { schema: { type: "object", properties, required } } },
});
const date = { type: "string", format: "date" };
const uuid = { type: "string", format: "uuid" };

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
          meta: { type: "object", properties: { limit: { type: "integer" }, offset: { type: "integer" }, total: { type: "integer" } } },
        },
        required: ["data", "meta"],
      },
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
    "/organizations": { get: { summary: "Your books and your role in each", responses: ok("Books") } },
    "/accounts": { get: { summary: "Chart of accounts", parameters: [org, q("type"), ...paging], responses: ok("Accounts", true) } },
    "/journal-entries": {
      get: {
        summary: "Journal entries, newest first",
        parameters: [org, q("from", date), q("to", date), q("status"), q("tag_id", uuid), ...paging],
        responses: ok("Entries", true),
      },
      post: {
        summary: "Post a balanced journal entry",
        parameters: [idem],
        requestBody: body(
          { organization_id: uuid, entry_date: date, memo: { type: "string" }, lines: { type: "array", items: ref("Line"), minItems: 2 } },
          ["organization_id", "entry_date", "lines"],
        ),
        responses: created("The entry"),
      },
    },
    "/journal-entries/{id}": { get: { summary: "One journal entry", parameters: [path("id")], responses: ok("The entry") } },
    "/journal-entries/{id}/void": {
      post: { summary: "Void a posted entry (not one booked from the bank feed)", parameters: [path("id"), idem], responses: ok("Voided") },
    },
    "/journal-entries/{id}/attachments": {
      get: { summary: "Attachments on a journal entry", parameters: [path("id")], responses: ok("Attachment metadata") },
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
        responses: created("The attachment"),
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
        responses: ok("Rows", true),
      },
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
        responses: ok("The updated bank transaction"),
      },
    },
    "/bank-transactions/{id}/ignore": {
      post: { summary: "Ignore an unreconciled bank transaction", parameters: [path("id"), idem], responses: ok("Ignored") },
    },
    "/bank-transactions/{id}/reopen": {
      post: { summary: "Re-open a categorized or ignored bank transaction", parameters: [path("id"), idem], responses: ok("Re-opened") },
    },
    "/tags": {
      get: { summary: "Tags", parameters: [org, ...paging], responses: ok("Tags", true) },
      post: {
        summary: "Make a tag",
        parameters: [idem],
        requestBody: body({ organization_id: uuid, name: { type: "string", maxLength: 50 }, color: { type: "string" } }, ["organization_id", "name"]),
        responses: created("The tag"),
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
      get: { summary: "Invoices with lines and payments", parameters: [org, q("status"), ...paging], responses: ok("Invoices", true) },
      post: { summary: "Make and post an invoice", parameters: [idem], requestBody: body({ organization_id: uuid }, ["organization_id"]), responses: created("The invoice") },
    },
    "/bills": {
      get: { summary: "Bills with lines and payments", parameters: [org, q("status"), ...paging], responses: ok("Bills", true) },
      post: { summary: "Make and post a bill", parameters: [idem], requestBody: body({ organization_id: uuid }, ["organization_id"]), responses: created("The bill") },
    },
  },
} as const;
