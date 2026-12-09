import { bigint, bigserial, boolean, integer, pgTable, text } from "drizzle-orm/pg-core";

/**
 * Postgres-vertaling van de SQLite-schema uit de Muse Spaces-versie.
 * Tabellen en kolomnamen zijn exact gelijk gebleven; alleen de types zijn
 * vertaald: INTEGER PRIMARY KEY AUTOINCREMENT -> BIGSERIAL, tijdstempels in
 * milliseconden -> BIGINT (gewone getallen, geen Date), active -> BOOLEAN.
 */

/** A real registered business (kapper, restaurant or schoonheidssalon). */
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
  /** Municipality where the business is located. */
  city: text("city").notNull().default(""),
  postcode: text("postcode"),
  /** Hours before the start until which a customer may cancel for free. */
  cancelHours: integer("cancel_hours").notNull().default(24),
  /** Default buffer (minutes) after each booking, unless the service overrides it. */
  bufferMin: integer("buffer_min").notNull().default(0),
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
  /** Buffer (minutes) after a booking of this service; null = use the business buffer. */
  bufferMin: integer("buffer_min"),
  active: boolean("active").notNull().default(true),
});

/** One opening window of a business. weekday: 0 = Sunday … 6 = Saturday (Europe/Brussels). */
export const openingHours = pgTable("opening_hours", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  weekday: integer("weekday").notNull(),
  openMin: integer("open_min").notNull(),
  closeMin: integer("close_min").notNull(),
  /** Optional break inside the window, in minutes after midnight (both or neither). */
  breakStartMin: integer("break_start_min"),
  breakEndMin: integer("break_end_min"),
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
  /** Unique 6-character code the customer uses to look up / review this booking. */
  referenceCode: text("reference_code").unique(),
  /** Staff member assigned to this booking (null = anyone / seat-based). */
  staffId: bigint("staff_id", { mode: "number" }),
  staffName: text("staff_name").notNull().default(""),
  noShow: boolean("no_show").notNull().default(false),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** One staff member of a business. */
export const staff = pgTable("staff", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  name: text("name").notNull(),
  role: text("role").notNull().default(""),
  active: boolean("active").notNull().default(true),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** Which staff members may perform a service (empty = anyone). */
export const serviceStaff = pgTable("service_staff", {
  serviceId: bigint("service_id", { mode: "number" }).notNull(),
  staffId: bigint("staff_id", { mode: "number" }).notNull(),
});

/** A period in which one staff member takes no bookings. */
export const staffBlocks = pgTable("staff_blocks", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  staffId: bigint("staff_id", { mode: "number" }).notNull(),
  startsAt: bigint("starts_at", { mode: "number" }).notNull(),
  endsAt: bigint("ends_at", { mode: "number" }).notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** Known customer of a business, keyed by normalised phone number. */
export const customers = pgTable("customers", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  phone: text("phone").notNull(),
  name: text("name").notNull().default(""),
  notes: text("notes").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** One review, linked to exactly one booking. */
export const reviews = pgTable("reviews", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  bookingId: bigint("booking_id", { mode: "number" }).notNull().unique(),
  rating: integer("rating").notNull(),
  text: text("text").notNull().default(""),
  customerName: text("customer_name").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** One waitlist entry: a customer waiting for a free slot at a business.
 *  date is "YYYY-MM-DD" (Brussels) or null = any day; afterMin/beforeMin
 *  are minutes after midnight, or null = no time window. */
export const waitlist = pgTable("waitlist", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  serviceId: bigint("service_id", { mode: "number" }).notNull(),
  date: text("date"),
  afterMin: integer("after_min"),
  beforeMin: integer("before_min"),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** A closed period of a business (holiday, …): no slots on any day from
 *  startDate to endDate inclusive, both "YYYY-MM-DD" (Brussels). */
export const businessClosures = pgTable("business_closures", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});
