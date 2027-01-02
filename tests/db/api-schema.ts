import { expect } from "vitest";
import { openApiDocument } from "@/lib/api/openapi";

type Schema = { $ref?: string; type?: string | string[]; enum?: unknown[]; properties?: Record<string, Schema>; items?: Schema };
export const schemas = openApiDocument.components.schemas as unknown as Record<string, Schema>;

// Throws where a value isn't what the schema says, a field too many included.
export function check(schema: Schema, value: unknown, at = "data"): void {
  if (schema.$ref) return check(schemas[schema.$ref.split("/").pop()!], value, at);
  if (schema.enum) return expect(schema.enum, at).toContain(value);
  const types = [schema.type].flat();
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  expect(types.map((t) => (t === "integer" ? "number" : t)), at).toContain(actual);
  if (actual === "array") (value as unknown[]).forEach((v, i) => check(schema.items!, v, `${at}[${i}]`));
  if (actual === "object") {
    expect(Object.keys(value as object).sort(), at).toEqual(Object.keys(schema.properties!).sort());
    for (const [key, child] of Object.entries(schema.properties!)) check(child, (value as Record<string, unknown>)[key], `${at}.${key}`);
  }
}
