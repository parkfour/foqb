import { badRequest, isCents, isDate, isUuid } from "@/lib/api/v1";
import { flag, name, text, type Parse, type RecordType, type Row } from "@/lib/api/records";
import { isUnbilled } from "@/lib/ar/time";
import { mileageAmount, standardMileageRate } from "@/lib/mileage/rates";

// What's logged day by day, then booked or billed together: mileage trips
// and hours worked.

const day: Parse = (value, field) => {
  if (!isDate(value)) throw badRequest(`${field} is a date, YYYY-MM-DD`);
  return value;
};
const idOrNull: Parse = (value, field) => {
  if (value !== null && !isUuid(value)) throw badRequest(`${field} is an id`);
  return value;
};
// More decimals than are kept would be rounded off unseen.
const number =
  (fits: (value: number) => boolean, what: string): Parse =>
  (value, field) => {
    if (typeof value !== "number" || !Number.isFinite(value) || !fits(value)) throw badRequest(`${field} is ${what}`);
    return value;
  };
const decimals = (value: number, places: number) => Number(value.toFixed(places)) === value;

const statusOf = (joined: unknown) => (joined as { status: string } | null)?.status;
const isBooked = (row: Row) => statusOf(row.journal_entries) === "posted";
const isInvoiced = (row: Row) => !isUnbilled({ invoices: row.invoices as { status: string } | null });

export const MILEAGE_TRIPS: RecordType = {
  table: "mileage_trips",
  columns: "id, trip_date, miles, rate, purpose, start_place, end_place, vehicle, journal_entry_id, journal_entries(status)",
  label: "Trip",
  date: "trip_date",
  fields: {
    trip_date: day,
    miles: number((n) => n > 0 && n < 1e9 && decimals(n, 1), "a number above zero, to a tenth of a mile"),
    rate: number((n) => n >= 0 && n < 100 && decimals(n, 4), "the amount per mile, zero or more, with at most four decimals"),
    purpose: name(1000),
    start_place: text(),
    end_place: text(),
    vehicle: text(),
  },
  required: ["trip_date", "miles", "purpose"],
  defaults: (values, userId) => ({ rate: standardMileageRate(values.trip_date as string), ...values, created_by: userId }),
  booked: { column: "journal_entry_id", by: isBooked, message: "This trip is booked; void its entry to change it" },
  extend: async (_supabase, rows) =>
    rows.map(({ journal_entries, ...row }) => ({
      ...row,
      amount: mileageAmount(Number(row.miles), Number(row.rate)),
      booked: statusOf(journal_entries) === "posted",
    })),
};

export const TIME_ENTRIES: RecordType = {
  table: "time_entries",
  columns: "id, user_id, work_date, hours, customer_id, item_id, description, billable, rate, invoice_id, invoices(status)",
  label: "Time entry",
  date: "work_date",
  filters: { customer_id: "id", billable: "flag" },
  fields: {
    work_date: day,
    hours: number((n) => n > 0 && n <= 24 && isCents(n), "above 0 and up to 24, with at most two decimals"),
    customer_id: idOrNull,
    item_id: idOrNull,
    description: text(),
    billable: flag,
    rate: (value, field) => (value === null ? null : number((n) => n >= 0 && n < 1e10 && isCents(n), "the amount per hour, zero or more, with at most two decimals")(value, field)),
  },
  required: ["work_date", "hours"],
  defaults: (values, userId) => ({ ...values, user_id: userId }),
  booked: { column: "invoice_id", by: isInvoiced, message: "These hours are on an invoice; void it to change them" },
  extend: async (_supabase, rows) => rows.map(({ invoices, ...row }) => ({ ...row, invoiced: isInvoiced({ invoices }) })),
};
