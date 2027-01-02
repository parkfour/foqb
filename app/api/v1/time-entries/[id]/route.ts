import { TIME_ENTRIES } from "@/lib/api/logs";
import { recordItem } from "@/lib/api/records";

export const { GET, PATCH, DELETE } = recordItem(TIME_ENTRIES);
