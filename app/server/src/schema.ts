import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** A real registered business (kapper, restaurant or schoonheidssalon in Lokeren). */
export const businesses = sqliteTable("businesses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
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
  /** End of the free 30-day pilot period (registration instant + 30 days). */
  trialEndsAt: integer("trial_ends_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** One bookable service of a business. templateId links to the standard category template, if any. */
export const services = sqliteTable("services", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  businessId: integer("business_id").notNull(),
  templateId: text("template_id"),
  label: text("label").notNull(),
  durationMin: integer("duration_min").notNull(),
  priceCents: integer("price_cents"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
});

/** One opening window of a business. weekday: 0 = Sunday … 6 = Saturday (Europe/Brussels). */
export const openingHours = sqliteTable("opening_hours", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  businessId: integer("business_id").notNull(),
  weekday: integer("weekday").notNull(),
  openMin: integer("open_min").notNull(),
  closeMin: integer("close_min").notNull(),
});

/** A period in which a business takes no bookings (holiday, fully booked by phone, …). */
export const blockedPeriods = sqliteTable("blocked_periods", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  businessId: integer("business_id").notNull(),
  startsAt: integer("starts_at", { mode: "timestamp_ms" }).notNull(),
  endsAt: integer("ends_at", { mode: "timestamp_ms" }).notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const bookings = sqliteTable("bookings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  businessId: integer("business_id").notNull(),
  businessName: text("business_name").notNull(),
  businessAddress: text("business_address").notNull(),
  category: text("category").notNull(),
  serviceId: integer("service_id"),
  serviceLabel: text("service_label").notNull(),
  startsAt: integer("starts_at", { mode: "timestamp_ms" }).notNull(),
  durationMin: integer("duration_min").notNull(),
  priceCents: integer("price_cents"),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  status: text("status", { enum: ["confirmed", "cancelled"] }).notNull().default("confirmed"),
  cancelledBy: text("cancelled_by", { enum: ["customer", "business"] }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
