import { bigint, bigserial, boolean, integer, pgTable, text } from "drizzle-orm/pg-core";

/**
 * Postgres-vertaling van de SQLite-schema uit de Muse Spaces-versie.
 * Tabellen en kolomnamen zijn exact gelijk gebleven; alleen de types zijn
 * vertaald: INTEGER PRIMARY KEY AUTOINCREMENT -> BIGSERIAL, tijdstempels in
 * milliseconden -> BIGINT (gewone getallen, geen Date), active -> BOOLEAN.
 */

/** A real registered business (kapper, restaurant or schoonheidssalon in Lokeren). */
export const businesses = pgTable("businesses", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  category: text("category", { enum: ["kapper", "restaurant", "schoonheid"] }).notNull(),
  address: text("address").notNull(),
  blurb: text("blurb").notNull().default(""),
  contactName: text("contact_name").notNull(),
  email: text("email").notNull(),
  phone: text("phone"),
  /** How many customers fit in one slot (chairs / tables / treatment rooms). */
  seats: integer("seats").notNull().default(1),
  /** SHA-256 hex of `${slug}:${accessCode}` — the plain code is never stored or returned. */
  accessCodeHash: text("access_code_hash").notNull(),
  status: text("status", { enum: ["actief", "gepauzeerd"] }).notNull().default("actief"),
  /** End of the free 30-day pilot period (registration instant + 30 days), as epoch ms. */
  trialEndsAt: bigint("trial_ends_at", { mode: "number" }).notNull(),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** One bookable service of a business. templateId links to the standard category template, if any. */
export const services = pgTable("services", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  templateId: text("template_id"),
  label: text("label").notNull(),
  durationMin: integer("duration_min").notNull(),
  priceCents: integer("price_cents"),
  active: boolean("active").notNull().default(true),
});

/** One opening window of a business. weekday: 0 = Sunday … 6 = Saturday (Europe/Brussels). */
export const openingHours = pgTable("opening_hours", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  weekday: integer("weekday").notNull(),
  openMin: integer("open_min").notNull(),
  closeMin: integer("close_min").notNull(),
});

/** A period in which a business takes no bookings (holiday, fully booked by phone, …). */
export const blockedPeriods = pgTable("blocked_periods", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  startsAt: bigint("starts_at", { mode: "number" }).notNull(),
  endsAt: bigint("ends_at", { mode: "number" }).notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

export const bookings = pgTable("bookings", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  businessName: text("business_name").notNull(),
  businessAddress: text("business_address").notNull(),
  category: text("category").notNull(),
  serviceId: bigint("service_id", { mode: "number" }),
  serviceLabel: text("service_label").notNull(),
  startsAt: bigint("starts_at", { mode: "number" }).notNull(),
  durationMin: integer("duration_min").notNull(),
  priceCents: integer("price_cents"),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  status: text("status", { enum: ["confirmed", "cancelled"] }).notNull().default("confirmed"),
  cancelledBy: text("cancelled_by", { enum: ["customer", "business"] }),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});
