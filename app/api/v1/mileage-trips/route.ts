import { MILEAGE_TRIPS } from "@/lib/api/logs";
import { recordCollection } from "@/lib/api/records";

// GET /api/v1/mileage-trips?organization_id=[&from=][&to=], and POST one.
export const { GET, POST } = recordCollection(MILEAGE_TRIPS);
