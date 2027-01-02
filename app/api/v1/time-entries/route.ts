import { TIME_ENTRIES } from "@/lib/api/logs";
import { recordCollection } from "@/lib/api/records";

// GET /api/v1/time-entries?organization_id=[&from=][&to=][&customer_id=]
// [&billable=], and POST one, as the token's own hours.
export const { GET, POST } = recordCollection(TIME_ENTRIES);
