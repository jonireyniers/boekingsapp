import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";

export { businesses, blockedPeriods, bookings, openingHours, services } from "./schema.js";

/**
 * Postgres-pool via DATABASE_URL + Drizzle-instantie.
 * De pool wordt aangemaakt bij import; er wordt pas verbinding gemaakt
 * wanneer een query draait. De URL zelf wordt nergens gelogd.
 */
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export const db = drizzle(pool, { schema });

export type Db = typeof db;
