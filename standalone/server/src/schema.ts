import { bigint, bigserial, boolean, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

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
  /** Maximum number of people per online booking (restaurants); more
   *  people must call the business. */
  maxPartySize: integer("max_party_size").notNull().default(8),
  /** Municipality where the business is located. */
  city: text("city").notNull().default(""),
  postcode: text("postcode"),
  /** Hours before the start until which a customer may cancel for free. */
  cancelHours: integer("cancel_hours").notNull().default(24),
  /** Default buffer (minutes) after each booking, unless the service overrides it. */
  bufferMin: integer("buffer_min").notNull().default(0),
  /** Eigen accentkleur van de zaak (#RRGGBB, null = de standaardkleur van de app). */
  accentColor: text("accent_color"),
  /** Eigen logo als data-URI in de database (net als de foto's). */
  logoDataUri: text("logo_data_uri"),
  /** Belgische feestdagen automatisch gesloten (standaard aan). */
  holidaysClosed: boolean("holidays_closed").notNull().default(true),
  /** Hoofdvestiging als dit een tweede vestiging is (null = hoofdvestiging).
   *  Vestigingen delen het e-mailadres en de toegangscode van de
   *  hoofdvestiging; diensten, openingstijden en medewerkers zijn per
   *  vestiging (batch 6). */
  parentBusinessId: bigint("parent_business_id", { mode: "number" }),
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

/** One package of a business: several services booked as one booking
 *  with one time slot and one price (batch 6). A package booking has
 *  serviceId null, serviceLabel = the package label and packageId set.
 *  Kortingsacties gelden per dienst en dus niet op pakketten: de korting
 *  zit in de pakketprijs zelf. */
export const packages = pgTable("packages", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  label: text("label").notNull(),
  priceCents: integer("price_cents"),
  durationMin: integer("duration_min").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** Which services are in a package (at least 2, at most 10). */
export const packageServices = pgTable(
  "package_services",
  {
    packageId: bigint("package_id", { mode: "number" }).notNull(),
    serviceId: bigint("service_id", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.packageId, t.serviceId] })],
);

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
  /** Terugkerende reeks waar deze boeking uit voortkomt (null = losse boeking). */
  recurringId: bigint("recurring_id", { mode: "number" }),
  /** Aantal personen bij deze boeking (restaurants; null = niet opgegeven). */
  partySize: integer("party_size"),
  /** Wens van de klant bij de boeking ("graag geen föhn", …). */
  wish: text("wish").notNull().default(""),
  /** Interne notitie van de zaak bij de boeking (batch 7): alleen
   *  zichtbaar voor de zaak in het dashboard, nooit voor de klant. */
  internalNote: text("internal_note").notNull().default(""),
  /** Naam van de persoon voor wie deze boeking is ("mijn moeder", "Jan").
   *  Leeg = de boeking is voor de boeker zelf. De boeker (customerName)
   *  blijft de contactpersoon (batch 6). */
  bookedForName: text("booked_for_name").notNull().default(""),
  /** Pakket waar deze boeking uit voortkomt (null = losse dienst).
   *  Een pakketboeking heeft serviceId null en serviceLabel = pakketnaam. */
  packageId: bigint("package_id", { mode: "number" }),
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
  /** Markering van de zaak: deze klant kwam minstens 2× niet opdagen. */
  flaggedNoShow: boolean("flagged_no_show").notNull().default(false),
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

/** One recurring booking series: the same service (and staff member, if
 *  chosen) every N weeks until the customer stops it. firstStartsAtMs is
 *  the anchor booking; nextStartsAtMs is the next repetition still to be
 *  created. Concrete bookings only come into existence once they fall
 *  inside the engine's 14-day horizon (see materializeRecurring);
 *  repetitions further away do not exist as bookings yet. */
export const recurringBookings = pgTable("recurring_bookings", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  serviceId: bigint("service_id", { mode: "number" }).notNull(),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  staffId: bigint("staff_id", { mode: "number" }),
  staffName: text("staff_name").notNull().default(""),
  intervalWeeks: integer("interval_weeks").notNull(),
  firstStartsAtMs: bigint("first_starts_at_ms", { mode: "number" }).notNull(),
  nextStartsAtMs: bigint("next_starts_at_ms", { mode: "number" }).notNull(),
  status: text("status", { enum: ["actief", "gestopt"] }).notNull().default("actief"),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** One discount promotion of a business: a percentage off one service
 *  (serviceId null = all services), on one weekday (weekday null = every
 *  day), inside a validity period (startDate t/m endDate, "YYYY-MM-DD").
 *  An expired promotion (endDate < today) does nothing. */
export const promotions = pgTable("promotions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  serviceId: bigint("service_id", { mode: "number" }),
  title: text("title").notNull().default(""),
  percent: integer("percent").notNull(),
  /** 0 = Sunday … 6 = Saturday (Europe/Brussels); null = every day. */
  weekday: integer("weekday"),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** One photo of a business, stored as a data URI in the database (text,
 *  no binary files: the GitHub snapshot push cannot push binary files,
 *  and photos belong to the database, not to the code). */
export const businessPhotos = pgTable("business_photos", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  dataUri: text("data_uri").notNull(),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** One public reply of a business to a review (one reply per review). */
export const reviewReplies = pgTable("review_replies", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  reviewId: bigint("review_id", { mode: "number" }).notNull().unique(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  text: text("text").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
  updatedAt: bigint("updated_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});

/** Vakantie/afwezigheid van één medewerker (startDate t/m endDate,
 *  "YYYY-MM-DD", Brussels): de medewerker is dan niet boekbaar, zonder
 *  dat de hele zaak hoeft te sluiten. Werkt zoals businessClosures,
 *  maar per medewerker: de datums worden in loadStaffData omgezet naar
 *  geblokkeerde tijdvakken, zodat slotsFor/firstFreeSlot — en dus
 *  "Eerst vrij", de slotlijsten en de chat — ze automatisch overslaan. */
export const staffVacations = pgTable("staff_vacations", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  staffId: bigint("staff_id", { mode: "number" }).notNull(),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now()),
});
