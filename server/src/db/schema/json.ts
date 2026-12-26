import { customType } from "drizzle-orm/pg-core";
import type { z } from "zod";

/**
 * A `jsonb` column that actually stores JSON.
 *
 * Drizzle's ordinary `jsonb()` serialises the value in `mapToDriverValue`, and Bun's `SQL` driver
 * serialises it again on the way to Postgres. Serialize once by passing values straight through to
 * the driver so SQL JSON operators (`payload->>'bot'`) stay queryable.
 *
 * Prefer {@link typedJsonb} for all new and refactored columns.
 */
export const jsonb = customType<{
  data: Record<string, unknown>;
  driverData: unknown;
}>({
  dataType: () => "jsonb",
  toDriver: (value) => value,
});

/**
 * Generic typed `jsonb` column that avoids double-encoding with Bun's SQL driver and optionally
 * validates values read back from PostgreSQL using a Zod schema.
 */
export function typedJsonb<T>(name: string, validator?: z.ZodType<T>) {
  return customType<{ data: T; driverData: unknown }>({
    dataType: () => "jsonb",
    toDriver: (value) => value,
    fromDriver: (raw) => (validator ? validator.parse(raw) : (raw as T)),
  })(name);
}
