import { MILEAGE_TRIPS } from "@/lib/api/logs";
import { recordItem } from "@/lib/api/records";

export const { GET, PATCH, DELETE } = recordItem(MILEAGE_TRIPS);
