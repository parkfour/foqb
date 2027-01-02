import { recordItem, TAGS } from "@/lib/api/records";

// Deleting a tag takes it off every entry too.
export const { GET, PATCH, DELETE } = recordItem(TAGS);
