// Standalone port of the Boekingsapp server actions (Muse Spaces).
// Same zod validation, same Dutch error messages and same response shapes
// as the source. Differences vs. the source:
// - No @hatch/space-sdk: each action is a plain async handler `handler(db, args)`
//   where `db` is the Drizzle pg instance from ./db.ts.
// - `ctx.invalidateQueries()` is dropped (REST has no query cache).
// - Timestamps are BIGINT epoch milliseconds (plain numbers, no Date).
// - aiChat tries the Groq LLM first (server/src/llm.ts) when
//   GROQ_API_KEY is set, and falls back silently to the deterministic
//   keyword extraction that was already the fallback in the source
//   (same questions, quick replies and proposal). Without a key the
//   chat behaves exactly as before.
import { z } from "zod";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import * as schema from "./schema.js";
import {
  CATEGORIES,
  HORIZON_DAYS,
  TZ,
  addDays,
  belgianHolidays,
  brusselsDateOf,
  brusselsToMs,
  closureToBlockedSpan,
  dateStrOf,
  firstFreeSlot,
  getTemplate,
  hmOf,
  hmOfMs,
  nlDateLabel,
  nlDateTimeLabel,
  parseHm,
  sha256Hex,
  slotsFor,
  upcomingBelgianHolidays,
  type BelgianHoliday,
  type BizData,
  type BlockedSpan,
  type BookingSpan,
  type CategoryId,
  type SlotInfo,
  type StaffMember,
  type TimeWindow,
  weekdayOf,
} from "./engine.js";
import type { Db } from "./db.js";
import { extractIntentWithLlm, type LlmIntent } from "./llm.js";

const categoryId = z.enum(["kapper", "restaurant", "schoonheid"]);
const okResponse = z.object({ ok: z.literal(true) });

// --- Shared helpers -----------------------------------------------------------

type BusinessRow = typeof schema.businesses.$inferSelect;
type ServiceRow = typeof schema.services.$inferSelect;
type BookingRow = typeof schema.bookings.$inferSelect;
type StaffRow = typeof schema.staff.$inferSelect;
type ReviewRow = typeof schema.reviews.$inferSelect;

function hashAccessCode(slug: string, code: string): string {
  return sha256Hex(`${slug}:${code}`);
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "zaak";
}

/** Belgian phone numbers compared on digits, +32/0032 folded back to 0. */
function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("0032")) digits = `0${digits.slice(4)}`;
  else if (digits.startsWith("32") && digits.length >= 11) digits = `0${digits.slice(2)}`;
  return digits;
}

interface BizAvailability {
  biz: BusinessRow;
  data: BizData;
  bookings: BookingSpan[];
  blocked: BlockedSpan[];
}

interface StaffData {
  staffByBusiness: Map<number, StaffRow[]>;
  serviceStaffIds: Map<number, number[]>;
  blocksByStaff: Map<number, BlockedSpan[]>;
}

/** Loads staff, service links and staff blocks for the given businesses. */
async function loadStaffData(db: Db, businessIds: number[]): Promise<StaffData> {
  const staffByBusiness = new Map<number, StaffRow[]>();
  const serviceStaffIds = new Map<number, number[]>();
  const blocksByStaff = new Map<number, BlockedSpan[]>();
  if (businessIds.length === 0) return { staffByBusiness, serviceStaffIds, blocksByStaff };
  const staffRows = await db
    .select()
    .from(schema.staff)
    .where(inArray(schema.staff.businessId, businessIds));
  for (const s of staffRows) {
    const list = staffByBusiness.get(s.businessId) ?? [];
    list.push(s);
    staffByBusiness.set(s.businessId, list);
  }
  const staffIds = staffRows.map((s) => s.id);
  if (staffIds.length > 0) {
    const links = await db
      .select()
      .from(schema.serviceStaff)
      .where(inArray(schema.serviceStaff.staffId, staffIds));
    for (const l of links) {
      const list = serviceStaffIds.get(l.serviceId) ?? [];
      list.push(l.staffId);
      serviceStaffIds.set(l.serviceId, list);
    }
    const blocks = await db
      .select()
      .from(schema.staffBlocks)
      .where(inArray(schema.staffBlocks.staffId, staffIds));
    for (const b of blocks) {
      const list = blocksByStaff.get(b.staffId) ?? [];
      list.push({ startsAtMs: b.startsAt, endsAtMs: b.endsAt });
      blocksByStaff.set(b.staffId, list);
    }
    // Vakantie per medewerker (batch 4): elke vakantieperiode wordt één
    // geblokkeerd tijdvak van 00:00 tot 24:00, net als bij de
    // sluitingsdagen van een zaak. Zo slaan slotsFor/firstFreeSlot —
    // en dus "Eerst vrij", de slotlijsten en de chat — die medewerker
    // automatisch over op die dagen, zonder dat de zaak hoeft te sluiten.
    const vacations = await db
      .select()
      .from(schema.staffVacations)
      .where(inArray(schema.staffVacations.staffId, staffIds));
    for (const v of vacations) {
      const list = blocksByStaff.get(v.staffId) ?? [];
      list.push(closureToBlockedSpan(v.startDate, v.endDate));
      blocksByStaff.set(v.staffId, list);
    }
  }
  return { staffByBusiness, serviceStaffIds, blocksByStaff };
}

/** BizData for one service: the business windows/buffer plus the staff
 *  linked to that service (empty = seat-based availability). */
function bizDataForService(avail: BizAvailability, service: ServiceRow, staffData: StaffData): BizData {
  const ids = staffData.serviceStaffIds.get(service.id) ?? [];
  const staff: StaffMember[] = [];
  for (const id of ids) {
    const row = (staffData.staffByBusiness.get(avail.biz.id) ?? []).find((s) => s.id === id);
    if (!row || !row.active) continue;
    staff.push({
      id: row.id,
      name: row.name,
      blocks: staffData.blocksByStaff.get(row.id) ?? [],
      bookings: avail.bookings.filter((b) => b.staffId === row.id),
    });
  }
  return { ...avail.data, staff };
}

/** Staff ids linked to a service (for toServiceOut). */
function staffIdsForService(serviceId: number, staffData: StaffData): number[] {
  return [...(staffData.serviceStaffIds.get(serviceId) ?? [])];
}

/** BizData met een gegeven lijst medewerkers (null = stoel-gebaseerd:
 *  iedereen kan de boeking uitvoeren). Deel van de generalisatie voor
 *  pakketten (batch 6): een pakket gebruikt de doorsnede van de
 *  medewerkers van zijn diensten. */
function bizDataForStaffIds(avail: BizAvailability, staffIds: number[] | null, staffData: StaffData): BizData {
  const staff: StaffMember[] = [];
  if (staffIds !== null) {
    for (const id of staffIds) {
      const row = (staffData.staffByBusiness.get(avail.biz.id) ?? []).find((s) => s.id === id);
      if (!row || !row.active) continue;
      staff.push({
        id: row.id,
        name: row.name,
        blocks: staffData.blocksByStaff.get(row.id) ?? [],
        bookings: avail.bookings.filter((b) => b.staffId === row.id),
      });
    }
  }
  return { ...avail.data, staff };
}

type PackageRow = typeof schema.packages.$inferSelect;

/** Medewerkers die alle gegeven diensten kunnen uitvoeren (doorsnede).
 *  null = geen enkele dienst beperkt de medewerker (stoel-gebaseerd).
 *  Een lege lijst betekent: de diensten beperken wel, maar niemand kan
 *  ze allemaal — het pakket is dan niet boekbaar. */
export function packageEligibleStaffIds(
  services: ServiceRow[],
  staffData: StaffData,
): number[] | null {
  let result: number[] | null = null;
  for (const svc of services) {
    const ids = staffData.serviceStaffIds.get(svc.id) ?? [];
    if (ids.length === 0) continue;
    result = result === null ? [...ids] : result.filter((id) => ids.includes(id));
  }
  return result;
}

/** BizData voor een pakket: alleen de medewerkers die alle diensten van
 *  het pakket kunnen uitvoeren. Alleen aanroepen als de doorsnede niet
 *  leeg is (lege doorsnede = niet boekbaar) of als er geen beperking is. */
function bizDataForPackage(avail: BizAvailability, services: ServiceRow[], staffData: StaffData): BizData {
  return bizDataForStaffIds(avail, packageEligibleStaffIds(services, staffData), staffData);
}

/** Pakket met zijn diensten laden. Een pakket waarvan een dienst
 *  intussen is uitgeschakeld of verdwenen, is niet meer boekbaar: de
 *  zaak past het pakket dan aan. `allowInactive` is alleen voor
 *  bestaande boekingen (verzetten van een pakketboeking waarvan het
 *  pakket intussen is uitgeschakeld). */
async function loadPackage(
  db: Db,
  businessId: number,
  packageId: number,
  allowInactive = false,
): Promise<{ pkg: PackageRow; services: ServiceRow[] }> {
  const pkgRows = await db.select().from(schema.packages).where(eq(schema.packages.id, packageId));
  const pkg = pkgRows[0];
  if (!pkg || pkg.businessId !== businessId) throw new Error("Onbekend pakket bij deze zaak.");
  if (!pkg.active && !allowInactive) throw new Error("Dit pakket is niet meer beschikbaar.");
  const links = await db
    .select()
    .from(schema.packageServices)
    .where(eq(schema.packageServices.packageId, pkg.id));
  const serviceRows =
    links.length > 0
      ? await db.select().from(schema.services).where(inArray(schema.services.id, links.map((l) => l.serviceId)))
      : [];
  const services = serviceRows.filter((s) => s.businessId === businessId && s.active);
  if (services.length !== links.length) {
    throw new Error("Eén van de diensten van dit pakket bestaat niet meer bij deze zaak.");
  }
  if (services.length === 0) throw new Error("Dit pakket heeft geen diensten meer.");
  return { pkg, services };
}

/** Diensten van een pakket valideren: ze bestaan, horen bij de zaak en
 *  zijn actief. Elke dienst telt maar één keer mee. */
async function validatePackageServices(db: Db, businessId: number, serviceIds: number[]): Promise<ServiceRow[]> {
  const unique = [...new Set(serviceIds)];
  if (unique.length !== serviceIds.length) {
    throw new Error("Kies elke dienst maar één keer in een pakket.");
  }
  const rows = await db.select().from(schema.services).where(inArray(schema.services.id, unique));
  const services = rows.filter((s) => s.businessId === businessId && s.active);
  if (services.length !== unique.length) {
    throw new Error("Eén van de gekozen diensten bestaat niet (meer) bij deze zaak.");
  }
  return services;
}

/** Loads opening hours, upcoming bookings and blocked periods for the given businesses. */
async function loadAvailability(
  db: Db,
  businessIds: number[],
  nowMs: number,
): Promise<Map<number, BizAvailability>> {
  const out = new Map<number, BizAvailability>();
  if (businessIds.length === 0) return out;
  const bizRows = await db
    .select()
    .from(schema.businesses)
    .where(inArray(schema.businesses.id, businessIds));
  const hourRows = await db
    .select()
    .from(schema.openingHours)
    .where(inArray(schema.openingHours.businessId, businessIds));
  const serviceRows = await db
    .select()
    .from(schema.services)
    .where(inArray(schema.services.businessId, businessIds));
  const bookingRows = await db
    .select()
    .from(schema.bookings)
    .where(
      and(
        inArray(schema.bookings.businessId, businessIds),
        eq(schema.bookings.status, "confirmed"),
        gte(schema.bookings.startsAt, nowMs - 24 * 3600_000),
      ),
    );
  const blockedRows = await db
    .select()
    .from(schema.blockedPeriods)
    .where(
      and(inArray(schema.blockedPeriods.businessId, businessIds), gte(schema.blockedPeriods.endsAt, nowMs)),
    );
  // Sluitingsdagen (vakantie, …): elke gesloten dag wordt één geblokkeerd
  // tijdvak van 00:00 tot 24:00, zodat slotsFor/firstFreeSlot — en dus
  // "Eerst vrij", de slotlijsten en de chat — ze automatisch overslaan.
  const closureRows = await db
    .select()
    .from(schema.businessClosures)
    .where(inArray(schema.businessClosures.businessId, businessIds));
  const todayStr = dateStrOf(brusselsDateOf(nowMs));
  for (const biz of bizRows) {
    const windowsByWeekday = new Map<
      number,
      { openMin: number; closeMin: number; breakStartMin: number | null; breakEndMin: number | null }[]
    >();
    for (const h of hourRows) {
      if (h.businessId !== biz.id) continue;
      const list = windowsByWeekday.get(h.weekday) ?? [];
      list.push({
        openMin: h.openMin,
        closeMin: h.closeMin,
        breakStartMin: h.breakStartMin,
        breakEndMin: h.breakEndMin,
      });
      windowsByWeekday.set(h.weekday, list);
    }
    out.set(biz.id, {
      biz,
      data: { id: biz.id, seats: biz.seats, bufferMin: biz.bufferMin, windowsByWeekday, staff: [] },
      bookings: bookingRows
        .filter((b) => b.businessId === biz.id)
        .map((b) => {
          const svc = serviceRows.find((s) => s.id === b.serviceId);
          return {
            id: b.id,
            startsAtMs: b.startsAt,
            durationMin: b.durationMin,
            staffId: b.staffId,
            bufferMin: svc?.bufferMin ?? biz.bufferMin,
          };
        }),
      blocked: [
        ...blockedRows
          .filter((b) => b.businessId === biz.id)
          .map((b) => ({ startsAtMs: b.startsAt, endsAtMs: b.endsAt })),
        ...closureRows
          .filter((c) => c.businessId === biz.id && c.endDate >= todayStr)
          .map((c) => closureToBlockedSpan(c.startDate, c.endDate)),
        // Feestdagen automatisch dicht (batch 5): een Belgische feestdag
        // gedraagt zich als een sluitingsdag van één dag, zodat de
        // finder, "Eerst vrij", de slotlijsten en de chat hem automatisch
        // overslaan. Uitzetbaar per zaak (holidaysClosed); de lijst met
        // feestdagen staat in engine.ts (belgianHolidays).
        ...(biz.holidaysClosed
          ? [...belgianHolidays(brusselsDateOf(nowMs).y), ...belgianHolidays(brusselsDateOf(nowMs).y + 1)]
              .filter((h) => h.date >= todayStr)
              .map((h) => closureToBlockedSpan(h.date, h.date))
          : []),
      ],
    });
  }
  return out;
}

/** Average rating (1 decimal, null when no reviews) + review count for businesses. */
async function reviewStats(
  db: Db,
  businessIds: number[],
): Promise<Map<number, { ratingAvg: number | null; reviewCount: number }>> {
  const out = new Map<number, { ratingAvg: number | null; reviewCount: number }>();
  for (const id of businessIds) out.set(id, { ratingAvg: null, reviewCount: 0 });
  if (businessIds.length === 0) return out;
  const rows = await db
    .select()
    .from(schema.reviews)
    .where(inArray(schema.reviews.businessId, businessIds));
  const sums = new Map<number, { sum: number; count: number }>();
  for (const r of rows) {
    const s = sums.get(r.businessId) ?? { sum: 0, count: 0 };
    s.sum += r.rating;
    s.count += 1;
    sums.set(r.businessId, s);
  }
  for (const [id, s] of sums) {
    out.set(id, { ratingAvg: Math.round((s.sum / s.count) * 10) / 10, reviewCount: s.count });
  }
  return out;
}

/** Booking ids (from the given list) that already have a review. */
async function reviewedBookingIds(db: Db, bookingIds: number[]): Promise<Set<number>> {
  const out = new Set<number>();
  if (bookingIds.length === 0) return out;
  const rows = await db
    .select()
    .from(schema.reviews)
    .where(inArray(schema.reviews.bookingId, bookingIds));
  for (const r of rows) out.add(r.bookingId);
  return out;
}

const REFERENCE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789";

/** Random 6-character reference code (letters A-Z, digits 2-9). */
function generateReferenceCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += REFERENCE_ALPHABET[Math.floor(Math.random() * REFERENCE_ALPHABET.length)];
  }
  return code;
}

/** Validates a staff id: exists, belongs to the business and is active. */
async function requireStaff(db: Db, businessId: number, staffId: number): Promise<StaffRow> {
  const rows = await db.select().from(schema.staff).where(eq(schema.staff.id, staffId));
  const row = rows[0];
  if (!row || row.businessId !== businessId) throw new Error("Medewerker niet gevonden bij deze zaak.");
  if (!row.active) throw new Error("Deze medewerker is niet actief.");
  return row;
}

/** Validates staff ids for a service: every id must belong to the business. */
async function validateServiceStaffIds(db: Db, businessId: number, staffIds: number[]): Promise<void> {
  if (staffIds.length === 0) return;
  const rows = await db.select().from(schema.staff).where(inArray(schema.staff.id, staffIds));
  if (rows.length !== staffIds.length || rows.some((r) => r.businessId !== businessId)) {
    throw new Error("Eén of meer medewerkers horen niet bij deze zaak.");
  }
}

/** Replaces the staff links of a service (empty list = anyone). */
async function setServiceStaff(db: Db, serviceId: number, staffIds: number[]): Promise<void> {
  await db.delete(schema.serviceStaff).where(eq(schema.serviceStaff.serviceId, serviceId));
  for (const staffId of staffIds) {
    await db.insert(schema.serviceStaff).values({ serviceId, staffId });
  }
}

async function activeServices(db: Db, businessIds: number[]): Promise<ServiceRow[]> {
  if (businessIds.length === 0) return [];
  const rows = await db
    .select()
    .from(schema.services)
    .where(and(inArray(schema.services.businessId, businessIds), eq(schema.services.active, true)));
  return rows;
}

async function requireBusiness(db: Db, businessId: number): Promise<BusinessRow> {
  const rows = await db.select().from(schema.businesses).where(eq(schema.businesses.id, businessId));
  const biz = rows[0];
  if (!biz) throw new Error("Zaak niet gevonden.");
  return biz;
}

/** Verifies the business access code; returns the business row. */
/** Toegangscode controleren. Een vestiging (batch 6) deelt de code van
 *  haar hoofdvestiging: haar hash is berekend met de slug van de
 *  hoofdvestiging, zodat dezelfde code bij elke vestiging werkt. */
async function authBusiness(db: Db, businessId: number, accessCode: string): Promise<BusinessRow> {
  const biz = await requireBusiness(db, businessId);
  let slug = biz.slug;
  if (biz.parentBusinessId !== null) {
    slug = (await requireBusiness(db, biz.parentBusinessId)).slug;
  }
  if (hashAccessCode(slug, accessCode) !== biz.accessCodeHash) {
    throw new Error("De toegangscode klopt niet voor deze zaak. Probeer opnieuw.");
  }
  return biz;
}

const businessOut = z.object({
  id: z.number(),
  slug: z.string(),
  name: z.string(),
  category: categoryId,
  address: z.string(),
  blurb: z.string(),
  contactName: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  seats: z.number(),
  /** Maximum aantal personen per online boeking (restaurants). */
  maxPartySize: z.number(),
  city: z.string(),
  postcode: z.string().nullable(),
  cancelHours: z.number(),
  bufferMin: z.number(),
  /** Eigen accentkleur (#RRGGBB, null = standaard) en logo (data-URI, null = geen logo). */
  accentColor: z.string().nullable(),
  logoDataUri: z.string().nullable(),
  /** Belgische feestdagen automatisch gesloten. */
  holidaysClosed: z.boolean(),
  status: z.enum(["actief", "gepauzeerd"]),
  trialEndsAtMs: z.number(),
  createdAtMs: z.number(),
});

type BusinessOut = z.infer<typeof businessOut>;

function toBusinessOut(row: BusinessRow): BusinessOut {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    category: row.category,
    address: row.address,
    blurb: row.blurb,
    contactName: row.contactName,
    email: row.email,
    phone: row.phone,
    seats: row.seats,
    maxPartySize: row.maxPartySize,
    city: row.city,
    postcode: row.postcode,
    cancelHours: row.cancelHours,
    bufferMin: row.bufferMin,
    accentColor: row.accentColor,
    logoDataUri: row.logoDataUri,
    holidaysClosed: row.holidaysClosed,
    status: row.status,
    trialEndsAtMs: row.trialEndsAt,
    createdAtMs: row.createdAt,
  };
}

const serviceOut = z.object({
  id: z.number(),
  businessId: z.number(),
  templateId: z.string().nullable(),
  label: z.string(),
  durationMin: z.number(),
  priceCents: z.number().nullable(),
  bufferMin: z.number().nullable(),
  staffIds: z.array(z.number()),
  active: z.boolean(),
});

function toServiceOut(row: ServiceRow, staffIds: number[] = []): z.infer<typeof serviceOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    templateId: row.templateId,
    label: row.label,
    durationMin: row.durationMin,
    priceCents: row.priceCents,
    bufferMin: row.bufferMin,
    staffIds,
    active: row.active,
  };
}

const bookingOut = z.object({
  id: z.number(),
  businessId: z.number(),
  businessName: z.string(),
  businessAddress: z.string(),
  category: z.string(),
  serviceId: z.number().nullable(),
  serviceLabel: z.string(),
  startsAtMs: z.number(),
  durationMin: z.number(),
  priceCents: z.number().nullable(),
  customerName: z.string(),
  customerPhone: z.string(),
  status: z.enum(["confirmed", "cancelled"]),
  cancelledBy: z.enum(["customer", "business"]).nullable(),
  referenceCode: z.string().nullable(),
  staffId: z.number().nullable(),
  staffName: z.string(),
  /** Aantal personen bij deze boeking (restaurants; null = niet opgegeven). */
  partySize: z.number().nullable(),
  /** Wens van de klant bij de boeking ("graag geen föhn", …). */
  wish: z.string(),
  /** Naam van de persoon voor wie deze boeking is (batch 6; leeg =
   *  de boeking is voor de boeker zelf). */
  bookedForName: z.string(),
  /** Pakket waar deze boeking uit voortkomt (batch 6; null = losse dienst). */
  packageId: z.number().nullable(),
  hasReview: z.boolean(),
  noShow: z.boolean(),
});

function toBookingOut(row: BookingRow, hasReview = false): z.infer<typeof bookingOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: row.businessName,
    businessAddress: row.businessAddress,
    category: row.category,
    serviceId: row.serviceId,
    serviceLabel: row.serviceLabel,
    startsAtMs: row.startsAt,
    durationMin: row.durationMin,
    priceCents: row.priceCents,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    status: row.status,
    cancelledBy: row.cancelledBy,
    referenceCode: row.referenceCode,
    staffId: row.staffId,
    staffName: row.staffName,
    partySize: row.partySize,
    wish: row.wish,
    bookedForName: row.bookedForName,
    packageId: row.packageId,
    hasReview,
    noShow: row.noShow,
  };
}

const staffOut = z.object({
  id: z.number(),
  name: z.string(),
  role: z.string(),
  active: z.boolean(),
});

function toStaffOut(row: StaffRow): z.infer<typeof staffOut> {
  return { id: row.id, name: row.name, role: row.role, active: row.active };
}

const reviewOut = z.object({
  id: z.number(),
  businessId: z.number(),
  bookingId: z.number(),
  rating: z.number(),
  text: z.string(),
  customerName: z.string(),
  createdAtMs: z.number(),
});

function toReviewOut(row: ReviewRow): z.infer<typeof reviewOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    bookingId: row.bookingId,
    rating: row.rating,
    text: row.text,
    customerName: row.customerName,
    createdAtMs: row.createdAt,
  };
}

// --- Kortingsacties ---------------------------------------------------------------

type PromotionRow = typeof schema.promotions.$inferSelect;

const promotionOut = z.object({
  id: z.number(),
  businessId: z.number(),
  serviceId: z.number().nullable(),
  serviceLabel: z.string().nullable(),
  title: z.string(),
  label: z.string(),
  percent: z.number(),
  weekday: z.number().nullable(),
  startDate: z.string(),
  endDate: z.string(),
  createdAtMs: z.number(),
});

const WEEKDAY_NAMES_NL = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];

/** True als de actie geldt voor deze dienst op deze Brusselse datum
 *  ("YYYY-MM-DD"): binnen de geldigheidsperiode, voor de juiste dienst
 *  (of alle diensten) en op de juiste weekdag (of elke dag). */
export function promotionAppliesTo(
  promo: { serviceId: number | null; weekday: number | null; startDate: string; endDate: string },
  serviceId: number,
  dateStr: string,
): boolean {
  if (dateStr < promo.startDate || dateStr > promo.endDate) return false;
  if (promo.serviceId !== null && promo.serviceId !== serviceId) return false;
  if (promo.weekday !== null && weekdayOf(dateStr) !== promo.weekday) return false;
  return true;
}

/** Leesbare omschrijving, bv. "Dinsdag −10% op Knippen — heren" of
 *  "Elke dag −15% op alle diensten". */
export function promotionLabel(
  promo: { percent: number; weekday: number | null; serviceId: number | null },
  serviceLabel: string | null,
): string {
  const dayPart =
    promo.weekday === null
      ? "Elke dag"
      : `${(WEEKDAY_NAMES_NL[promo.weekday] ?? "")[0]?.toUpperCase() ?? ""}${(WEEKDAY_NAMES_NL[promo.weekday] ?? "").slice(1)}`;
  const what = promo.serviceId === null ? "alle diensten" : serviceLabel ?? "deze dienst";
  return `${dayPart} −${promo.percent}% op ${what}`;
}

/** Prijs na korting: als meerdere acties gelden, wint het hoogste
 *  percentage (kortingen stapelen niet). Zonder actie of zonder prijs
 *  blijft de prijs ongewijzigd. */
export function discountedPriceCents(
  priceCents: number | null,
  promos: { serviceId: number | null; weekday: number | null; startDate: string; endDate: string; percent: number }[],
  serviceId: number,
  dateStr: string,
): number | null {
  if (priceCents === null) return null;
  let best = 0;
  for (const p of promos) {
    if (promotionAppliesTo(p, serviceId, dateStr) && p.percent > best) best = p.percent;
  }
  if (best <= 0) return priceCents;
  return Math.max(0, Math.round((priceCents * (100 - best)) / 100));
}

/** Alle acties van de gegeven zaken, gegroepeerd per zaak-id. */
async function loadPromotions(db: Db, businessIds: number[]): Promise<Map<number, PromotionRow[]>> {
  const map = new Map<number, PromotionRow[]>();
  if (businessIds.length === 0) return map;
  const rows = await db
    .select()
    .from(schema.promotions)
    .where(inArray(schema.promotions.businessId, businessIds));
  for (const r of rows) {
    const list = map.get(r.businessId) ?? [];
    list.push(r);
    map.set(r.businessId, list);
  }
  return map;
}

function toPromotionOut(row: PromotionRow, serviceLabel: string | null): z.infer<typeof promotionOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    serviceId: row.serviceId,
    serviceLabel,
    title: row.title,
    label: promotionLabel(row, serviceLabel),
    percent: row.percent,
    weekday: row.weekday,
    startDate: row.startDate,
    endDate: row.endDate,
    createdAtMs: row.createdAt,
  };
}

// --- Eigen stijl per zaak (accentkleur + logo) ----------------------------------

/** Geeft een Nederlandse foutmelding terug als de accentkleur geen
 *  geldige hexkleur is (#RRGGBB, bv. #17573a), anders null. Null of een
 *  lege waarde betekent: geen eigen kleur, gebruik de standaardkleur.
 *  De leesbaarheid wordt aan de klantkant gegarandeerd: de tekstkleur
 *  op de accentkleur wordt gekozen op basis van de helderheid (zie
 *  accentTextColor in client/src/lib.ts), zodat elke geldige kleur
 *  leesbaar blijft. */
export function validateAccentColor(color: string | null | undefined): string | null {
  if (color === null || color === undefined || color.trim() === "") return null;
  if (!/^#[0-9a-fA-F]{6}$/.test(color.trim())) {
    return "Kies een kleur in het formaat #RRGGBB, bijvoorbeeld #17573a.";
  }
  return null;
}

// --- Bedrijfsfoto's -----------------------------------------------------------------

/** Maximaal 6 foto's per zaak. */
export const MAX_PHOTOS_PER_BUSINESS = 6;
/** Maximaal ±1 MB binaire data per foto → ±1,4 MB als data-URI. */
export const MAX_PHOTO_DATA_URI_LENGTH = 1_400_000;

/** Geeft een Nederlandse foutmelding terug als de data-URI geen geldige
 *  foto is (of te groot), anders null. */
export function validatePhotoDataUri(dataUri: string): string | null {
  if (!/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(dataUri)) {
    return "Kies een foto in JPG-, PNG-, WEBP- of GIF-formaat.";
  }
  if (dataUri.length > MAX_PHOTO_DATA_URI_LENGTH) {
    return "Deze foto is te groot (maximaal ongeveer 1 MB). Kies een kleinere foto.";
  }
  return null;
}

// --- Reacties op reviews ------------------------------------------------------------

const replyOut = z.object({
  id: z.number(),
  reviewId: z.number(),
  text: z.string(),
  createdAtMs: z.number(),
  updatedAtMs: z.number(),
});

function toReplyOut(row: typeof schema.reviewReplies.$inferSelect): z.infer<typeof replyOut> {
  return {
    id: row.id,
    reviewId: row.reviewId,
    text: row.text,
    createdAtMs: row.createdAt,
    updatedAtMs: row.updatedAt,
  };
}

async function insertBooking(
  db: Db,
  biz: BusinessRow,
  /** Dienst van de boeking; null bij een pakketboeking (dan geldt `pkg`). */
  service: ServiceRow | null,
  startsAtMs: number,
  customerName: string,
  customerPhone: string,
  staff?: { id: number; name: string } | null,
  /** Reeks waar deze boeking uit voortkomt (alleen bij terugkerende afspraken). */
  recurringId?: number | null,
  /** Aantal personen (restaurants; null = niet opgegeven). */
  partySize?: number | null,
  /** Wens van de klant bij de boeking ("graag geen föhn", …). */
  wish?: string | null,
  /** Pakket waar deze boeking uit voortkomt (batch 6). Een pakketboeking
   *  heeft service null, serviceLabel = de pakketnaam en packageId gezet.
   *  Kortingsacties gelden per dienst en dus niet op pakketten: de
   *  korting zit in de pakketprijs zelf. */
  pkg?: { id: number; label: string; durationMin: number; priceCents: number | null } | null,
  /** Naam van de persoon voor wie deze boeking is (batch 6; leeg =
   *  de boeking is voor de boeker zelf). */
  bookedFor?: string | null,
): Promise<z.infer<typeof bookingOut>> {
  // Prijs: bij een pakket de pakketprijs (zonder kortingsactie); bij een
  // losse dienst de prijs na korting op de boekingsdatum. Verzetten
  // behoudt de oorspronkelijke prijs (moveBooking raakt priceCents niet aan).
  const dateStr = dateStrOf(brusselsDateOf(startsAtMs));
  const isPackage = pkg !== null && pkg !== undefined;
  let priceCents: number | null;
  if (isPackage) {
    priceCents = pkg.priceCents;
  } else if (service) {
    const promos = await loadPromotions(db, [biz.id]);
    priceCents = discountedPriceCents(service.priceCents, promos.get(biz.id) ?? [], service.id, dateStr);
  } else {
    throw new Error("Kies een dienst om te boeken.");
  }
  // Unieke referentiecode; bij een conflict (zeldzaam) opnieuw proberen.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const result = await db
        .insert(schema.bookings)
        .values({
          businessId: biz.id,
          businessName: biz.name,
          businessAddress: biz.address,
          category: biz.category,
          serviceId: isPackage ? null : service!.id,
          serviceLabel: isPackage ? pkg.label : service!.label,
          startsAt: startsAtMs,
          durationMin: isPackage ? pkg.durationMin : service!.durationMin,
          priceCents,
          customerName,
          customerPhone: normalizePhone(customerPhone),
          referenceCode: generateReferenceCode(),
          staffId: staff?.id ?? null,
          staffName: staff?.name ?? "",
          recurringId: recurringId ?? null,
          partySize: partySize ?? null,
          wish: (wish ?? "").trim().slice(0, 200),
          packageId: isPackage ? pkg.id : null,
          bookedForName: (bookedFor ?? "").trim().slice(0, 80),
        })
        .returning();
      const row = result[0];
      if (!row) throw new Error("Boeken is niet gelukt. Probeer het opnieuw.");
      return toBookingOut(row, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/duplicate key|unique constraint/i.test(msg) && attempt < 4) continue;
      throw err;
    }
  }
  throw new Error("Boeken is niet gelukt. Probeer het opnieuw.");
}

interface Candidate {
  avail: BizAvailability;
  service: ServiceRow;
  slotMs: number;
  staffId: number | null;
  staffName: string | null;
}

/** Soonest free slot across all active businesses offering this template service.
 *  Met een tijdvenster telt alleen een slot waarvan de starttijd in het
 *  venster valt. onlyDateStr is één dag ("morgen") of een reeks dagen
 *  ("volgende week", "dit weekend"); zonder datum geldt de hele horizon. */
async function findEarliestCandidate(
  db: Db,
  catId: CategoryId,
  templateId: string,
  nowMs: number,
  onlyDateStr?: string | string[],
  staffId?: number,
  timeWindow?: TimeWindow,
): Promise<Candidate | null> {
  let bizRows = await db
    .select()
    .from(schema.businesses)
    .where(and(eq(schema.businesses.category, catId), eq(schema.businesses.status, "actief")));
  if (bizRows.length === 0) return null;
  if (staffId !== undefined) {
    // A chosen staff member only works at their own business.
    const staffRows = await db.select().from(schema.staff).where(eq(schema.staff.id, staffId));
    const member = staffRows[0];
    if (!member || !member.active) throw new Error("Medewerker niet gevonden bij deze zaak.");
    bizRows = bizRows.filter((b) => b.id === member.businessId);
    if (bizRows.length === 0) return null;
  }
  const services = (await activeServices(db, bizRows.map((b) => b.id))).filter(
    (s) => s.templateId === templateId,
  );
  if (services.length === 0) return null;
  // Terugkerende afspraken: herhalingen die intussen binnen de horizon
  // vallen eerst concreet maken, zodat ze als bezette slots meetellen.
  await materializeRecurring(db, bizRows.map((b) => b.id), nowMs);
  const availability = await loadAvailability(db, bizRows.map((b) => b.id), nowMs);
  const staffData = await loadStaffData(db, bizRows.map((b) => b.id));
  const dates =
    onlyDateStr === undefined ? undefined : Array.isArray(onlyDateStr) ? onlyDateStr : [onlyDateStr];
  let best: Candidate | null = null;
  for (const service of services) {
    const avail = availability.get(service.businessId);
    if (!avail) continue;
    const linkedIds = staffData.serviceStaffIds.get(service.id) ?? [];
    if (staffId !== undefined && linkedIds.length > 0 && !linkedIds.includes(staffId)) continue;
    const data = bizDataForService(avail, service, staffData);
    const slot = earliestSlotInDates(
      data,
      service.durationMin,
      avail.bookings,
      avail.blocked,
      nowMs,
      dates,
      staffId,
      timeWindow,
    );
    if (slot && (!best || slot.startsAtMs < best.slotMs)) {
      best = { avail, service, slotMs: slot.startsAtMs, staffId: slot.staffId, staffName: slot.staffName };
    }
  }
  return best;
}

/** Eerste vrije slot binnen een reeks dagen (of de hele horizon als er
 *  geen dagen gegeven zijn). */
function earliestSlotInDates(
  data: BizData,
  durationMin: number,
  bookings: BookingSpan[],
  blocked: BlockedSpan[],
  nowMs: number,
  dates: string[] | undefined,
  staffId?: number,
  timeWindow?: TimeWindow,
): SlotInfo | null {
  if (!dates) {
    return firstFreeSlot(data, durationMin, bookings, blocked, nowMs, undefined, staffId, timeWindow);
  }
  let best: SlotInfo | null = null;
  for (const d of dates) {
    const slot = firstFreeSlot(data, durationMin, bookings, blocked, nowMs, d, staffId, timeWindow);
    if (slot && (!best || slot.startsAtMs < best.startsAtMs)) best = slot;
  }
  return best;
}

// --- AI-assistent (LLM eerst, regels als vangnet) -----------------------------
// De Spaces-versie riep een model aan via de SDK en viel bij een fout terug op
// keywordExtract. De standalone-versie probeert eerst de Groq-LLM
// (server/src/llm.ts) als GROQ_API_KEY gezet is en valt bij elke fout stil
// terug op diezelfde deterministische extractie: zelfde vragen, quick
// replies en voorstel.

const timingPref = z.enum(["asap", "today", "tomorrow", "day_after_tomorrow", "next_week", "weekend", "this_week"]);
type TimingPref = z.infer<typeof timingPref>;

export interface AiState {
  category: CategoryId | null;
  templateId: string | null;
  timing: TimingPref | null;
  /** Eén concrete dag ("vrijdag") als YYYY-MM-DD, uit de LLM-intentie.
   *  Wint van een timing-woord; null als er geen vaste dag is. */
  onlyDate: string | null;
  name: string | null;
  /** Tijdvenster in minuten vanaf middernacht (null = geen grens): bv. "na
   *  16 uur" -> afterMin 960. Blijft bewaard over beurten heen. */
  afterMin: number | null;
  beforeMin: number | null;
  /** Beheer-intent: een bestaande boeking annuleren of verzetten. */
  manage: "cancel" | "reschedule" | null;
  /** De klant vroeg "wat heb ik geboekt?": boekingen opzoeken op
   *  telefoonnummer of referentiecode (identificatie via refCode /
   *  managePhone, net als bij beheer). */
  lookupBookings: boolean;
  /** Referentiecode van de te beheren boeking (door de gebruiker opgegeven). */
  refCode: string | null;
  /** Telefoonnummer van de te beheren boeking (als er geen code is). */
  managePhone: string | null;
  /** Doel van een verzetting (dag en/of tijdvenster), bewaard over beurten
   *  heen: de gebruiker geeft het doel vaak in een andere beurt dan de
   *  referentiecode. Een nieuw doel overschrijft alleen de velden die het
   *  zelf noemt (bv. een nieuwe dag behoudt het oude uur). dateList is een
   *  reeks dagen ("volgende week", "dit weekend"); onlyDateStr is één dag. */
  manageTarget: {
    onlyDateStr: string | null;
    dateList: string[] | null;
    afterMin: number | null;
    beforeMin: number | null;
  } | null;
  /** Voorgesteld nieuw tijdstip voor verzetten, wacht op "ja" van de gebruiker.
   *  staffId/staffName: nieuwe medewerker bij het verzet (batch 7);
   *  null = dezelfde medewerker als de oorspronkelijke boeking. */
  pendingReschedule: {
    bookingId: number;
    startsAtMs: number;
    businessName: string;
    serviceLabel: string;
    staffId: number | null;
    staffName: string | null;
  } | null;
  /** Medewerkerwissel bij het verzetten (batch 7): de klant wil naar een
   *  andere medewerker dan de oorspronkelijke. Bewaard over beurten
   *  heen, net als het verzetdoel. Alleen gebruikt in de beheerflow. */
  manageStaffId: number | null;
  manageStaffName: string | null;
  /** Medewerkersnaam uit het bericht ("bij Emma"), nog niet opgelost naar
   *  een medewerker-id. */
  staffNameHint: string | null;
  /** Opgeloste medewerker (id), of null als er geen voorkeur is. */
  staffId: number | null;
  /** Aantal personen voor de boeking ("tafel voor 4 personen",
   *  restaurants). Blijft bewaard over beurten heen en gaat mee in het
   *  boekingsvoorstel. */
  partySize: number | null;
  /** De assistent vroeg "Bij wie wil je terecht?": een losse naam als
   *  antwoord (bv. de quick reply "Emma") geldt dan als medewerkerskeuze. */
  awaitingStaff: boolean;
  /** Wens van de klant bij de boeking ("graag geen föhn", …). Blijft
   *  bewaard over beurten heen en gaat mee in het boekingsvoorstel. */
  wish: string | null;
  /** Naam van de persoon voor wie de boeking is (batch 6, bv. "mijn
   *  moeder"): blijft bewaard over beurten heen en gaat mee in het
   *  boekingsvoorstel. De boeker blijft de contactpersoon. */
  bookedFor: string | null;
  /** Voorgesteld alternatief tijdstip omdat het gevraagde venster vol was;
   *  wacht op "ja" of "nee" van de gebruiker. */
  pendingAlternative: {
    businessId: number;
    businessName: string;
    businessAddress: string;
    serviceId: number;
    serviceLabel: string;
    durationMin: number;
    priceCents: number | null;
    startsAtMs: number;
    staffId: number | null;
    staffName: string | null;
    /** Aantal personen dat meegaat in het alternatief. */
    partySize: number | null;
    /** Naam van de persoon voor wie de boeking is (batch 6). */
    bookedFor: string | null;
  } | null;
}

/** Lege chat-status, bv. na een voltooide annulering of verzetting. */
export const freshAiState: AiState = {
  category: null,
  templateId: null,
  timing: null,
  onlyDate: null,
  name: null,
  afterMin: null,
  beforeMin: null,
  manage: null,
  lookupBookings: false,
  refCode: null,
  managePhone: null,
  manageTarget: null,
  pendingReschedule: null,
  manageStaffId: null,
  manageStaffName: null,
  staffNameHint: null,
  staffId: null,
  partySize: null,
  awaitingStaff: false,
  /** Wens van de klant bij de boeking ("graag geen föhn", …). */
  wish: null,
  /** Naam van de persoon voor wie de boeking is (batch 6). */
  bookedFor: null,
  pendingAlternative: null,
};

function applyExactMatch(state: AiState, lastUserText: string): AiState {
  const t = lastUserText.trim().toLowerCase().replace(/[.!?]+$/, "");
  const next: AiState = { ...state };
  if (t === "kapper") next.category = "kapper";
  else if (t === "restaurant") next.category = "restaurant";
  else if (t === "schoonheidssalon" || t === "schoonheid") next.category = "schoonheid";
  for (const cat of CATEGORIES) {
    for (const tr of cat.templates) {
      if (t === tr.label.toLowerCase()) {
        next.category = cat.id;
        next.templateId = tr.id;
      }
    }
  }
  if (t === "zo snel mogelijk") next.timing = "asap";
  else if (t === "vandaag") next.timing = "today";
  else if (t === "morgen") next.timing = "tomorrow";
  else if (t === "overmorgen") next.timing = "day_after_tomorrow";
  else if (t === "volgende week") next.timing = "next_week";
  else if (t === "dit weekend") next.timing = "weekend";
  else if (t === "deze week") next.timing = "this_week";
  return next;
}

// --- Tekstnormalisatie en typfouttolerantie ----------------------------------
// Alles regelgebaseerd: accenten eraf, kleine letters, en een edit-afstand
// van 1 voor woorden van 4+ letters, zodat "kappr", "masage" en "knippe"
// begrepen worden. Drempel 1 (niet 2). Kanttekening: "kleren" is ook
// afstand 1 van "kleuren", maar onschadelijk — een behandeling wordt pas
// gezocht als de categorie al vaststaat, en "kleren" zet geen categorie.

/** Kleine letters zonder accenten ("coiffeur" blijft "coiffeur", "vóór" wordt "voor"). */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Klassieke edit-afstand (Levenshtein) tussen twee woorden. */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n]!;
}

/** Bekende valse vrienden: echte woorden op edit-afstand 1 van een
 *  trefwoord die iets anders betekenen ("kleren" is geen "kleuren").
 *  Een exact trefwoord wint altijd; alleen de typfout-variant wordt
 *  geweigerd. */
const FALSE_FRIENDS: Record<string, string[]> = {
  kleuren: ["kleren"],
};

/** True als een woord in de tekst (bijna) gelijk is aan een trefwoord:
 *  exact, of één tikfout bij woorden van 4+ letters. */
export function fuzzyIncludes(text: string, keywords: string[]): boolean {
  const words = normalizeText(text)
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 2);
  for (const w of words) {
    for (const kw of keywords) {
      if (w === kw) return true;
      if (FALSE_FRIENDS[kw]?.includes(w)) continue;
      if (w.length >= 4 && kw.length >= 4 && levenshtein(w, kw) === 1) return true;
    }
  }
  return false;
}

// --- Medewerkersvoorkeur ("bij Emma") ----------------------------------------

/** Woorden die nooit een voornaam van een medewerker zijn. Ze kunnen
 *  wel achter "bij"/"met"/"door" staan in een gewone zin ("met iets
 *  ontspannends", "met twee personen", "met korting") — zonder deze
 *  lijst zou de chat ze als medewerker lezen en antwoorden met "Ik ken
 *  geen medewerker met de naam 'Iets'". */
const STAFF_HINT_STOPWORDS = new Set([
  "de",
  "het",
  "een",
  "mijn",
  "je",
  "u",
  "die",
  "deze",
  "zelfde",
  "dezelfde",
  "eerste",
  "beste",
  "iets",
  "iemand",
  "iedereen",
  "niemand",
  "alles",
  "wat",
  "wie",
  "leuk",
  "leuke",
  "leuks",
  "ontspannend",
  "ontspannends",
  "fijn",
  "fijne",
  "fijns",
  "lekkers",
  "twee",
  "drie",
  "vier",
  "vijf",
  "zes",
  "zeven",
  "acht",
  "negen",
  "tien",
  "korting",
  "actie",
  "cadeau",
  "cadeaubon",
  "auto",
  "fiets",
]);

/** Beoordeelt of een woord een medewerkersnaam kan zijn. Geeft de
 *  genormaliseerde voornaam terug, of null. Een woord telt alleen als
 *  medewerker als het (a) niet in de stoplijst staat, en (b) een bekende
 *  voornaam is (kleine letters toegestaan, bv. "bij emma"), of (c) met
 *  een hoofdletter in de oorspronkelijke tekst staat (bv. "bij Piet":
 *  onbekende naam, de chat vraagt dan door). Een gewoon woord in kleine
 *  letters ("met iets") wordt dus stil genegeerd. Zonder bekende
 *  voornamen geldt alleen de hoofdletterregel. */
export function normalizeStaffHint(raw: string, knownFirstNames?: string[]): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const name = normalizeText(trimmed);
  if (STAFF_HINT_STOPWORDS.has(name)) return null;
  if (knownFirstNames) {
    const known = new Set(knownFirstNames.map((n) => normalizeText(n)));
    if (known.has(name)) return name;
  }
  if (/^[A-ZÀ-Ÿ]/.test(trimmed)) return name;
  return null;
}

/** Medewerkerwissel bij het verzetten (batch 7): de naam na "naar",
 *  "bij", "met" of "door" in een beheerszin ("verzet mijn afspraak naar
 *  Emma", "verzet naar Lotte morgen om 16 uur"), maar alleen als die
 *  naam een medewerker van déze zaak is (voornamen, genormaliseerd).
 *  "naar morgen" is dus geen medewerker — "morgen" staat niet in de
 *  medewerkerslijst. Meerdere kandidaten ("naar vrijdag bij Emma"):
 *  de eerste die een medewerker is wint. Geeft de genormaliseerde
 *  voornaam terug, of null. */
export function parseManageStaffHint(text: string, firstNames: string[]): string | null {
  const names = new Set(firstNames.map((n) => normalizeText(n)));
  if (names.size === 0) return null;
  const lower = normalizeText(text);
  const re = /\b(?:naar|bij|met|door)\s+([a-z][a-z]+)/g;
  for (const m of lower.matchAll(re)) {
    if (m[1] && names.has(m[1])) return m[1];
  }
  return null;
}

/** Haalt een medewerkersnaam uit "bij Emma" / "liefst bij Lotte" / "met
 *  Sophie". Geeft de genormaliseerde voornaam terug, of null. "Bij
 *  dezelfde kapper als vorige keer" is geen naam (geen geschiedenis) en
 *  geeft null: de chat negeert die wens dan stil. Een gewoon woord
 *  ("met iets ontspannends") is ook geen naam: zie normalizeStaffHint.
 *  Met bekende voornamen (uit de database) telt een naam in kleine
 *  letters ook ("bij emma"); zonder die lijst geldt alleen de
 *  hoofdletterregel. */
export function parseStaffHint(text: string, knownFirstNames?: string[]): string | null {
  if (/\bdezelfde\b/i.test(text) && /\b(kapper|medewerker)\b/i.test(text)) return null;
  const m = text.match(/\b(?:graag bij|liefst bij|bij|met|door)\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ]+)/i);
  if (!m?.[1]) return null;
  return normalizeStaffHint(m[1], knownFirstNames);
}

// --- Ja/nee-herkenning (gedeeld door beheer en alternatief-voorstel) ---------

export function isAffirmative(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  return /^(ja|jawel|doe maar|bevestig(en)?|ok[ée]?|graag)\b/.test(t);
}

export function isNegative(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  return /^(nee|neen|niet|liever niet)\b/.test(t);
}

// --- Info-vragen: prijs en openingsuren --------------------------------------

/** Herkent een prijs- of openingsvraag. Geeft null als het bericht ook
 *  boeken of beheren bedoelt: dan wint de boekings- of beheerflow. */
export function detectInfoIntent(text: string): "price" | "hours" | null {
  const lower = normalizeText(text);
  if (/\b(annul|afzeg|verzet|verplaats|boek|afspraak|reserver)/.test(lower)) return null;
  if (/\b(hoeveel kost|wat kost|prijs|hoe duur|wat is de prijs|kosten)\b/.test(lower)) return "price";
  if (/\b(openingstijden|openingsuren|openingsuur)\b/.test(lower)) return "hours";
  if (/\b(hoe laat|wanneer)\b/.test(lower) && /\b(open|opent|gaat|sluit|dicht|begint)\b/.test(lower)) return "hours";
  if (/\btot hoe laat\b/.test(lower)) return "hours";
  return null;
}

// --- Datums voor timing ("overmorgen", "volgende week", "dit weekend") ------

/** Maandag t/m zondag van volgende week ("YYYY-MM-DD"). */
export function nextWeekDates(nowMs: number): string[] {
  const today = dateStrOf(brusselsDateOf(nowMs));
  const wd = weekdayOf(today); // 0 = zondag .. 6 = zaterdag
  let delta = (1 - wd + 7) % 7;
  if (delta === 0) delta = 7; // maandag vandaag: volgende week begint over 7 dagen
  const monday = addDays(today, delta);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Komende zaterdag en zondag. Valt "dit weekend" op een zaterdag, dan is
 *  die zaterdag vandaag. */
export function weekendDates(nowMs: number): string[] {
  const today = dateStrOf(brusselsDateOf(nowMs));
  const wd = weekdayOf(today);
  const sat = addDays(today, (6 - wd + 7) % 7);
  return [sat, addDays(sat, 1)];
}

/** Dagen waarbinnen een timing zoekt (null = hele 14-daagse horizon). */
export function datesForTiming(timing: TimingPref | null, nowMs: number): string[] | null {
  const today = dateStrOf(brusselsDateOf(nowMs));
  if (timing === "today") return [today];
  if (timing === "tomorrow") return [addDays(today, 1)];
  if (timing === "day_after_tomorrow") return [addDays(today, 2)];
  if (timing === "next_week") return nextWeekDates(nowMs);
  if (timing === "weekend") return weekendDates(nowMs);
  return null; // asap / this_week: hele horizon
}

// --- Tijdvenster uit gewone taal ("na 16 uur", "voor 12 uur", "om 16 uur", ...) ---------
// Eén uurdeel: "16", "16:30", "16.30", "16u" of "16u30" -> minuten vanaf
// middernacht, of null bij een ongeldig uur.
const HOUR_PART = "(\\d{1,2})(?:[.:](\\d{2})|u(\\d{2})?)?";

function hourToMin(h: string | undefined, m1: string | undefined, m2: string | undefined): number | null {
  if (h === undefined) return null;
  const hour = Number(h);
  const min = Number(m1 ?? m2 ?? "0");
  if (hour < 0 || hour > 23 || min < 0 || min > 59) return null;
  return hour * 60 + min;
}

function matchHour(re: RegExp, text: string): number | null {
  const m = text.match(re);
  return m ? hourToMin(m[1], m[2], m[3]) : null;
}

/** Haalt een tijdvenster uit één gebruikersbericht (kleine letters).
 *  Generiek: elk uur, niet alleen 16:00. Geeft { afterMin, beforeMin }
 *  met null waar de gebruiker geen grens noemde. Expliciete uren winnen
 *  van dagdelen; een dagdeel vult alleen een nog lege grens in. */
export function parseTimeWindow(text: string): { afterMin: number | null; beforeMin: number | null } {
  const lower = text.toLowerCase();
  let afterMin: number | null = null;
  let beforeMin: number | null = null;

  // "tussen 10 en 12 uur" / "van 10 tot 12 uur" eerst: dat is een
  // gesloten venster en wint van losse "na"/"voor" in dezelfde zin.
  const between = lower.match(
    new RegExp(`\\btussen\\s+${HOUR_PART}\\s*(?:uur|u\\b)?\\s+en\\s+${HOUR_PART}\\s*(?:uur|u\\b)?`),
  );
  const fromTo = lower.match(
    new RegExp(`\\bvan\\s+${HOUR_PART}\\s*(?:uur|u\\b)?\\s+tot\\s+${HOUR_PART}\\s*(?:uur|u\\b)?`),
  );
  const range = between ?? fromTo;
  if (range) {
    afterMin = hourToMin(range[1], range[2], range[3]);
    beforeMin = hourToMin(range[4], range[5], range[6]);
  }
  // "na 16 uur" / "vanaf 16:30" / "na 16u" / "na 18u30".
  if (afterMin === null) {
    afterMin = matchHour(new RegExp(`\\b(?:na|vanaf)\\s+${HOUR_PART}\\s*(?:uur|u\\b)?`), lower);
  }
  // "voor 12 uur" / "vóór 12:00".
  if (beforeMin === null) {
    beforeMin = matchHour(new RegExp(`\\bv[oó][oó]r\\s+${HOUR_PART}\\s*(?:uur|u\\b)?`), lower);
  }
  // "om 16 uur" / "om 16:00" / "om 16u" / "rond 16 uur": een exact
  // tijdstip — zoek vanaf dat uur. (Dit was het gat: "om 16 u" werd
  // helemaal genegeerd, waardoor het voorstel het vroegste slot van de
  // dag werd in plaats van 16:00.)
  if (afterMin === null) {
    afterMin = matchHour(new RegExp(`\\b(?:om|rond)\\s+${HOUR_PART}\\s*(?:uur|u\\b)?`), lower);
  }
  // Dagdelen, alleen als de grens nog leeg is.
  if (afterMin === null && /'s avonds|vanavond/.test(lower)) afterMin = 18 * 60;
  if (beforeMin === null && /'s ochtends|'s morgens|in de ochtend/.test(lower)) beforeMin = 12 * 60;
  if (afterMin === null && beforeMin === null && /'s middags|in de middag/.test(lower)) {
    afterMin = 12 * 60;
    beforeMin = 18 * 60;
  }
  return { afterMin, beforeMin };
}

/** Menselijke weergave van een tijdvenster, bv. " vanaf 16:00" of
 *  " tussen 10:00 en 12:00". Lege string als er geen venster is. */
export function formatTimeWindow(state: { afterMin: number | null; beforeMin: number | null }): string {
  const { afterMin, beforeMin } = state;
  if (afterMin != null && beforeMin != null) {
    return ` tussen ${hmOf(afterMin)} en ${hmOf(beforeMin)}`;
  }
  if (afterMin != null) return ` vanaf ${hmOf(afterMin)}`;
  if (beforeMin != null) return ` vóór ${hmOf(beforeMin)}`;
  return "";
}

// --- Chat-beheer: een bestaande boeking annuleren of verzetten ---------------

/** Herkent een opzoekvraag in een gebruikersbericht: "wat heb ik
 *  geboekt?", "mijn boekingen", "welke afspraken heb ik nog?". */
export function detectLookupIntent(text: string): boolean {
  const lower = normalizeText(text);
  if (/\b(annul\w*|afzeggen|verzet\w*|verplaats\w*|boek|reserver)\b/.test(lower)) return false;
  return (
    /\bwat heb ik geboekt\b/.test(lower) ||
    /\bmijn boekingen\b/.test(lower) ||
    /\bmijn afspraken\b/.test(lower) ||
    /\bwelke (boekingen|afspraken) heb ik\b/.test(lower) ||
    /\btoon (mijn )?(boekingen|afspraken)\b/.test(lower) ||
    /\bwat staat er op mijn naam\b/.test(lower) ||
    /\bheb ik nog een (boeking|afspraak)\b/.test(lower) ||
    /\bwanneer is mijn (volgende )?(boeking|afspraak)\b/.test(lower)
  );
}

/** Eén regel per komende boeking voor in het chat-antwoord, bv.
 *  "1) donderdag 10 december om 16:00: Knippen — heren bij Kapsalon
 *  Voorbeeld (bij Emma), code K7X2PQ." Met index null geen nummer
 *  (voor één enkele boeking). */
export function formatLookupBookingLine(
  index: number | null,
  b: { startsAtMs: number; serviceLabel: string; businessName: string; staffName: string; referenceCode: string | null },
): string {
  const staff = b.staffName ? ` (bij ${b.staffName})` : "";
  const code = b.referenceCode ? `, code ${b.referenceCode}` : "";
  const prefix = index === null ? "" : `${index}) `;
  return `${prefix}${nlDateTimeLabel(b.startsAtMs)}: ${b.serviceLabel} bij ${b.businessName}${staff}${code}.`;
}

/** Herkent een wens in een gebruikersbericht ("graag geen föhn",
 *  "liever geen föhn", "allergie voor amandelolie", "mijn wens is …").
 *  De rest van de zin wordt genomen zoals hij is — de zaak leest hem
 *  letterlijk in het dashboard. Max 200 tekens. */
export function detectWish(normalized: string): string | null {
  const patterns: RegExp[] = [
    /(?:graag|liever)\s+((?:geen|niet)\s+.+)/,
    /allergie\s+((?:voor|aan)\s+.+)/,
    /(?:(?:mijn|een)\s+)?wens\s*(?:is|:)\s*(.+)/,
  ];
  for (const re of patterns) {
    const m = re.exec(normalized);
    if (!m) continue;
    const raw = m[1]!.replace(/[.!?]+$/, "").trim();
    if (raw.length === 0) continue;
    const wish = raw.charAt(0).toUpperCase() + raw.slice(1);
    return wish.slice(0, 200);
  }
  return null;
}

/** Herkent "boeken voor iemand anders" in een gebruikersbericht (batch
 *  6): "boek een knipbeurt voor mijn moeder", "voor mijn vader", "voor
 *  Jan", "voor iemand anders" (zonder naam -> null). Geeft de naam
 *  terug zoals de klant hem schreef (hoofdletter), of null. "Voor mij"
 *  en "voor mezelf" tellen niet mee: dat is boeken voor jezelf. Een
 *  tweede woord telt alleen mee als het geen dag- of tijdwoord is
 *  ("moeder morgen" -> "moeder", "Jan Jansen" -> "Jan Jansen"). */
export function detectBookedFor(text: string): string | null {
  const m = text.match(
    /(?:boek(?:en)?|afspraak|knipbeurt|behandeling|kapper|kapsalon|restaurant|schoonheid)\b[^.?!]*?\bvoor\s+(?:mijn\s+)?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’-]{1,30})(?:\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’-]{1,30}))?/i,
  );
  if (!m?.[1]) return null;
  let name = m[1].trim();
  const lower = name.toLowerCase();
  if (lower === "mij" || lower === "mezelf" || lower === "ons" || lower === "iemand") return null;
  if (/^(mijn|de|het|een)\b/.test(lower)) return null;
  const second = m[2];
  if (second) {
    const stopWords = new Set([
      "morgen", "vandaag", "overmorgen", "maandag", "dinsdag", "woensdag", "donderdag",
      "vrijdag", "zaterdag", "zondag", "weekend", "om", "na", "voor", "in", "op",
      "uur", "uren", "zo", "snel", "mogelijk", "graag", "een", "de", "het", "keer",
      "en", "mij", "mezelf",
    ]);
    if (!stopWords.has(second.toLowerCase())) name += ` ${second}`;
  }
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Herkent een beheer-intent in een gebruikersbericht: annuleren of verzetten. */
export function detectManageIntent(text: string): "cancel" | "reschedule" | null {
  const lower = text.toLowerCase();
  if (/\b(annul\w*|afzeggen|cancel\w*)\b/.test(lower)) return "cancel";
  if (/\b(verzet\w*|verplaats\w*)\b/.test(lower)) return "reschedule";
  if (/\b(verander\w*|wijzig\w*)\b/.test(lower) && /\b(afspraak|boeking|tijd|dag|moment)\b/.test(lower)) {
    return "reschedule";
  }
  return null;
}

/** Haalt een referentiecode (6 tekens) uit een bericht, of null. Een los
 *  woord van 6 tekens telt alleen mee als er een cijfer in zit ("morgen"
 *  is dus geen code); achter "referentiecode" telt elk token van 6 tekens. */
export function extractRefCode(text: string): string | null {
  const labelled = text.match(/referentie ?code[:\s]*([A-Za-z0-9]{6})/i);
  if (labelled?.[1]) return labelled[1].toUpperCase();
  const m = text.match(/\b(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6}\b/);
  return m ? m[0].toUpperCase() : null;
}

/** Haalt een Belgisch telefoonnummer uit een bericht, of null. */
export function extractPhone(text: string): string | null {
  const m = text.match(/(?:\+32|0032|0)[\s.()-]*(\d[\s.()-]*){7,}/);
  if (!m) return null;
  const digits = normalizePhone(m[0]);
  return digits.length >= 9 && digits.length <= 10 ? digits : null;
}

/** Doel van een verzetting uit één bericht: een datum ("vandaag",
 *  "morgen", "overmorgen", "volgende week", "dit weekend" of een weekdag
 *  — de eerstvolgende dag met die weekdag) en/of een tijdvenster via
 *  parseTimeWindow. Alleen dit bericht telt, zodat een oude dag uit een
 *  eerdere beurt het nieuwe doel niet kan overschrijven. */
export function targetFromText(
  text: string,
  nowMs: number,
): {
  onlyDateStr?: string;
  dateList?: string[];
  afterMin: number | null;
  beforeMin: number | null;
} {
  const lower = text.toLowerCase();
  const today = dateStrOf(brusselsDateOf(nowMs));
  let onlyDateStr: string | undefined;
  let dateList: string[] | undefined;
  if (/vandaag/.test(lower)) onlyDateStr = today;
  else if (/overmorgen/.test(lower)) onlyDateStr = addDays(today, 2);
  else if (/morgen/.test(lower)) onlyDateStr = addDays(today, 1);
  else if (/volgende week/.test(lower)) dateList = nextWeekDates(nowMs);
  else if (/dit weekend|komend weekend/.test(lower)) dateList = weekendDates(nowMs);
  else {
    const days = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
    for (let i = 0; i < 7; i++) {
      if (lower.includes(days[i]!)) {
        let delta = (i - weekdayOf(today) + 7) % 7;
        if (delta === 0) delta = 7;
        onlyDateStr = addDays(today, delta);
        break;
      }
    }
  }
  const win = parseTimeWindow(text);
  let afterMin = win.afterMin;
  let beforeMin = win.beforeMin;
  // "morgen 16 uur" / "vrijdag 10:00" / "overmorgen 9 uur": een kaal uur
  // direct achter een dag, zonder "om" ervoor — ook dat is een tijdstip,
  // geen duur.
  if (afterMin === null && beforeMin === null) {
    const dayHour = lower.match(
      new RegExp(
        `\\b(?:vandaag|morgen|overmorgen|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)\\s+(?:om\\s+)?${HOUR_PART}\\s*(?:uur|u\\b)?`,
      ),
    );
    if (dayHour) {
      const m = hourToMin(dayHour[1], dayHour[2], dayHour[3]);
      if (m !== null) afterMin = m;
    }
  }
  return { onlyDateStr, dateList, afterMin, beforeMin };
}

/** Aantal personen uit een bericht ("tafel voor 4 personen", "met 2
 *  personen", "voor 6 personen"). Alleen cijfers (1–50); Nederlandse
 *  telwoorden ("met z'n vieren") worden niet herkend. Geeft null als er
 *  geen aantal in staat. */
export function parsePartySize(text: string): number | null {
  const lower = normalizeText(text);
  const m = lower.match(/(?:tafel\s+voor|voor|met)\s+(\d{1,2})\s*(?:personen|pers|mensen)?/);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < 1 || n > 50) return null;
  return n;
}

export function keywordExtract(
  messages: { role: "user" | "assistant"; content: string }[],
  base: AiState,
  knownFirstNames?: string[],
): AiState {
  const next: AiState = { ...base };
  const userText = messages
    .filter((m) => m.role === "user")
    .map((m) => m.content)
    .join("\n");
  // Genormaliseerd (kleine letters, geen accenten) zodat "coiffeur",
  // "kapsalon" en "schoonheidssalon" meedoen; de naam-extractie hieronder
  // gebruikt de oorspronkelijke tekst met hoofdletters.
  const lower = normalizeText(userText);
  // Wens van de klant ("graag geen föhn", "allergie voor …"): wordt
  // bewaard in de state en meegegeven bij de boeking.
  if (!next.wish) {
    const wish = detectWish(lower);
    if (wish) next.wish = wish;
  }
  if (!next.category) {
    if (/kapper|haar|knip|baard|kappr|coiffeur|coiffeuse|kapster|barbier|kapsalon|hairstylist|haarstylist|scheren|scheer/.test(lower))
      next.category = "kapper";
    else if (/restaurant|eten|tafel|diner|lunch|brasserie|resto\b/.test(lower)) next.category = "restaurant";
    else if (/schoonheid|massage|manicure|pedicure|gelaat|nagel|beauty|wellness|nagelstudio|nagelsalon|salon/.test(lower))
      next.category = "schoonheid";
    else if (fuzzyIncludes(userText, ["kapper"])) next.category = "kapper";
    else if (fuzzyIncludes(userText, ["restaurant"])) next.category = "restaurant";
    else if (fuzzyIncludes(userText, ["schoonheid"])) next.category = "schoonheid";
    // Een (verkeerd gespelde) behandeling verraadt ook de categorie:
    // "masage" is geen "massage" voor een regex, maar wel voor fuzzy.
    else if (fuzzyIncludes(userText, ["knippen", "kleuren", "baard"])) next.category = "kapper";
    else if (fuzzyIncludes(userText, ["lunch", "diner"])) next.category = "restaurant";
    else if (fuzzyIncludes(userText, ["massage", "manicure", "pedicure", "gelaat"])) next.category = "schoonheid";
  }
  if (next.category && !next.templateId) {
    const kw: Record<string, [RegExp, string][]> = {
      kapper: [
        [/kleuren|kleur|verven|verf/, "kleuren-knippen"],
        [/baard|scheren|scheer/, "baard"],
        [/kind/, "kinderen"],
        [/dames|vrouw/, "knippen-dames"],
        [/heren|man\b/, "knippen-heren"],
      ],
      restaurant: [
        [/groep/, "diner-groep"],
        [/lunch|middag/, "lunch"],
        [/diner|avond|eten/, "diner"],
      ],
      schoonheid: [
        [/gelaat|gezicht|gezichtsbehandeling/, "gelaat"],
        [/massage/, "massage"],
        [/manicure|nagel|handverzorging/, "manicure"],
        [/pedicure|voet|voetverzorging/, "pedicure"],
        [/wenkbrauw|wimper/, "wenkbrauwen"],
      ],
    };
    for (const [re, id] of kw[next.category] ?? []) {
      if (re.test(lower)) {
        next.templateId = id;
        break;
      }
    }
    // Tikfouten ("masage", "knippe"): één tikfout op het trefwoord telt mee.
    if (!next.templateId) {
      const fuzzyKw: Record<string, [string[], string][]> = {
        kapper: [
          [["kleuren"], "kleuren-knippen"],
          [["baard"], "baard"],
          [["dames"], "knippen-dames"],
          [["heren"], "knippen-heren"],
        ],
        restaurant: [
          [["lunch"], "lunch"],
          [["diner"], "diner"],
          [["groep"], "diner-groep"],
        ],
        schoonheid: [
          [["gelaat"], "gelaat"],
          [["massage"], "massage"],
          [["manicure"], "manicure"],
          [["pedicure"], "pedicure"],
          [["wenkbrauwen"], "wenkbrauwen"],
        ],
      };
      for (const [words, id] of fuzzyKw[next.category] ?? []) {
        if (fuzzyIncludes(userText, words)) {
          next.templateId = id;
          break;
        }
      }
    }
  }
  if (!next.timing) {
    if (/zo snel mogelijk|zo vlug mogelijk|snel|eerste vrije/.test(lower)) next.timing = "asap";
    else if (/overmorgen/.test(lower)) next.timing = "day_after_tomorrow";
    else if (/vandaag/.test(lower)) next.timing = "today";
    else if (/morgen/.test(lower)) next.timing = "tomorrow";
    else if (/volgende week/.test(lower)) next.timing = "next_week";
    else if (/dit weekend|komend weekend|weekend/.test(lower)) next.timing = "weekend";
    else if (/deze week/.test(lower)) next.timing = "this_week";
  }
  if (!next.name) {
    const m = userText.match(/(?:mijn naam is|ik heet|naam is)\s+([A-ZÀ-Ÿ][a-zà-ÿ]+(?:\s+[A-ZÀ-Ÿ][a-zà-ÿ]+)?)/);
    if (m?.[1]) next.name = m[1];
  }
  // Medewerkersvoorkeur ("bij Emma") en tijdvenster uit het laatste
  // gebruikersbericht. Een nieuwe naam wist de vorige medewerkerskeuze.
  // Staat er geen grens in (bv. alleen een behandelingskeuze), dan blijft
  // het venster uit de eerdere beurten bewaard.
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (lastUser) {
    const hint = parseStaffHint(lastUser.content, knownFirstNames);
    if (hint && hint !== next.staffNameHint) {
      next.staffNameHint = hint;
      next.staffId = null;
      next.awaitingStaff = false;
    } else if (!hint && next.awaitingStaff) {
      // De assistent vroeg "Bij wie wil je terecht?": een losse naam als
      // antwoord (bv. de quick reply "Emma") geldt als medewerkerskeuze.
      const bare = lastUser.content.trim().toLowerCase().replace(/[.!?]+$/, "");
      if (/^[a-zà-ÿ][a-zà-ÿ]+$/.test(bare) && bare !== "ja" && bare !== "nee") {
        next.staffNameHint = normalizeText(bare);
        next.staffId = null;
        next.awaitingStaff = false;
      }
    }
    const win = parseTimeWindow(lastUser.content);
    if (win.afterMin !== null || win.beforeMin !== null) {
      next.afterMin = win.afterMin;
      next.beforeMin = win.beforeMin;
    }
    // Aantal personen ("tafel voor 4 personen"): een nieuw aantal in
    // dit bericht overschrijft het oude; anders blijft het bewaarde
    // aantal staan. Alleen voor restaurants relevant, maar de
    // extractie is generiek — de boeking bewaart het aantal en de
    // server houdt het tegen het maximum van de zaak.
    const party = parsePartySize(lastUser.content);
    if (party !== null) next.partySize = party;
    // Boeken voor iemand anders ("boek een knipbeurt voor mijn moeder"):
    // een nieuwe naam in dit bericht overschrijft de oude; anders
    // blijft de bewaarde naam staan.
    const bookedFor = detectBookedFor(lastUser.content);
    if (bookedFor) next.bookedFor = bookedFor;
  }
  return next;
}

/** Legt een LLM-intentie over de regelgebaseerde chat-status heen.
 *  Alleen velden die de LLM echt noemt (niet null) overschrijven de
 *  regels; de rest blijft staan. Bij intent "other" verandert er
 *  niets. Een ongeldige behandeling of een datum buiten de 14-daagse
 *  horizon wordt genegeerd: de regels blijven dan gelden. */
export function applyLlmIntent(
  state: AiState,
  intent: LlmIntent,
  nowMs: number,
  knownFirstNames?: string[],
): AiState {
  if (intent.intent === "other") return state;
  let next: AiState = { ...state };
  const today = dateStrOf(brusselsDateOf(nowMs));
  const horizonEnd = addDays(today, HORIZON_DAYS - 1);
  const validDate =
    intent.date && intent.date >= today && intent.date <= horizonEnd ? intent.date : null;

  // Een andere categorie is een nieuw verzoek: eerdere keuzes wissen.
  if (intent.category && intent.category !== next.category) {
    next = {
      ...next,
      category: intent.category,
      templateId: null,
      timing: null,
      onlyDate: null,
      afterMin: null,
      beforeMin: null,
      staffNameHint: null,
      staffId: null,
      partySize: null,
      awaitingStaff: false,
      wish: null,
      bookedFor: null,
    };
  } else if (intent.category) {
    next.category = intent.category;
  }

  // Behandeling: alleen als die bestaat in de (nieuwe) categorie.
  if (intent.templateId && next.category && getTemplate(next.category, intent.templateId)) {
    next.templateId = intent.templateId;
  }

  // Dag: een concrete datum wint van een timing-woord en omgekeerd.
  if (validDate) {
    next.onlyDate = validDate;
    next.timing = null;
  } else if (intent.timing) {
    next.timing = intent.timing;
    next.onlyDate = null;
  }

  // Tijdvenster: noemt de LLM een grens, dan vervangt die het hele
  // venster (zoals de regels ook doen).
  if (intent.afterMin !== null || intent.beforeMin !== null) {
    next.afterMin = intent.afterMin;
    next.beforeMin = intent.beforeMin;
  }

  // Medewerker: een nieuwe naam wist de opgeloste medewerker. Een
  // gewoon woord uit de LLM ("iets") is geen medewerker: zie
  // normalizeStaffHint. Zonder bekende voornamen geldt alleen de
  // hoofdletterregel, zodat bestaande aanroepen blijven werken.
  if (intent.staffName) {
    const hint = normalizeStaffHint(intent.staffName, knownFirstNames);
    if (hint && hint !== next.staffNameHint) {
      next.staffNameHint = hint;
      next.staffId = null;
      next.awaitingStaff = false;
    }
  }

  // Aantal personen ("tafel voor 4 personen"): alleen als de LLM het
  // echt noemt; anders blijft het bewaarde aantal staan.
  if (intent.partySize !== null && intent.partySize !== undefined) {
    next.partySize = intent.partySize;
  }

  // Opzoeken ("wat heb ik geboekt?"): geen boekings- of beheer-intent.
  // De identificatie (code of telefoon) wordt bewaard, zodat een
  // vervolg als "verzet die afspraak" meteen door kan naar beheer.
  if (intent.intent === "lookup") {
    next = {
      ...next,
      lookupBookings: true,
      manage: null,
      pendingReschedule: null,
      pendingAlternative: null,
    };
    if (intent.refCode) {
      const code = intent.refCode.trim().toUpperCase();
      if (/^[A-Z0-9]{6}$/.test(code)) next.refCode = code;
    }
    if (intent.phone) {
      const phone = intent.phone.trim();
      if (phone.length >= 7) next.managePhone = phone;
    }
  }

  // Beheer: een nieuwe beheer-intent wist een lopend boekingsverzoek,
  // zoals de regels ook doen.
  if (
    (intent.intent === "cancel" || intent.intent === "reschedule") &&
    intent.intent !== next.manage
  ) {
    next = {
      ...next,
      manage: intent.intent,
      pendingReschedule: null,
      pendingAlternative: null,
      manageTarget: null,
      manageStaffId: null,
      manageStaffName: null,
      timing: null,
      onlyDate: null,
      afterMin: null,
      beforeMin: null,
    };
  }
  if (intent.intent === "cancel" || intent.intent === "reschedule") {
    if (intent.refCode) {
      const code = intent.refCode.trim().toUpperCase();
      if (/^[A-Z0-9]{6}$/.test(code)) next.refCode = code;
    }
    if (intent.phone) {
      const phone = intent.phone.trim();
      if (phone.length >= 7) next.managePhone = phone;
    }
    // Verzetdoel uit de LLM-intentie, samengevoegd met het bewaarde doel
    // (doel en code komen vaak in aparte berichten).
    if (intent.intent === "reschedule") {
      const prev = next.manageTarget;
      const onlyDateStr =
        validDate ??
        (intent.timing === "today"
          ? today
          : intent.timing === "tomorrow"
            ? addDays(today, 1)
            : intent.timing === "day_after_tomorrow"
              ? addDays(today, 2)
              : undefined);
      const dateList =
        intent.timing === "next_week"
          ? nextWeekDates(nowMs)
          : intent.timing === "weekend"
            ? weekendDates(nowMs)
            : undefined;
      if (
        onlyDateStr !== undefined ||
        dateList !== undefined ||
        intent.afterMin !== null ||
        intent.beforeMin !== null
      ) {
        next.manageTarget = {
          onlyDateStr:
            onlyDateStr !== undefined
              ? onlyDateStr
              : dateList !== undefined
                ? null
                : (prev?.onlyDateStr ?? null),
          dateList:
            dateList !== undefined
              ? dateList
              : onlyDateStr !== undefined
                ? null
                : (prev?.dateList ?? null),
          afterMin: intent.afterMin ?? prev?.afterMin ?? null,
          beforeMin: intent.beforeMin ?? prev?.beforeMin ?? null,
        };
      }
    }
  }

  if (intent.name && !next.name) next.name = intent.name.trim();

  // Boeken voor iemand anders ("boek een knipbeurt voor mijn moeder"):
  // alleen als de LLM het echt noemt; anders blijft de bewaarde naam
  // staan.
  if (intent.bookedFor) next.bookedFor = intent.bookedFor.trim();
  return next;
}

/** Vaste voorkeuren van de klant (batch 7, uit localStorage in de
 *  browser): alleen invullen wat de klant in dit gesprek nog niet zelf
 *  noemde, en alleen binnen dezelfde categorie als waar de voorkeur
 *  bewaard is — een "Emma" bij de kapper is niet dezelfde als een
 *  "Emma" in een schoonheidssalon. De categorie wordt nooit uit een
 *  voorkeur gehaald: pas als de klant zelf een categorie koos, vullen
 *  we de behandeling en de medewerker in. Zo kan een voorkeur nooit
 *  een verkeerde boeking opdringen. Een voorkeur voor een medewerker
 *  die de gekozen dienst niet doet, wordt verderop netjes afgehandeld
 *  (de chat vraagt dan wie het wel moet doen). */
export function applyCustomerPreferences(
  state: AiState,
  prefs:
    | { category?: CategoryId | null; templateId?: string | null; staffNameHint?: string | null }
    | null
    | undefined,
): AiState {
  if (!prefs || !state.category || prefs.category !== state.category) return state;
  const next: AiState = { ...state };
  if (!next.templateId && prefs.templateId) {
    next.templateId = prefs.templateId;
  }
  if (!next.staffNameHint && !next.staffId && prefs.staffNameHint) {
    next.staffNameHint = prefs.staffNameHint;
  }
  return next;
}

function templateQuestion(state: AiState): string {
  if (!state.category) return "Wat wil je boeken: een kapper, een restaurant of een schoonheidssalon?";
  if (!state.templateId) {
    if (state.category === "kapper") return "Wat moet de kapper voor je doen?";
    if (state.category === "restaurant") return "Gaat het om een lunch, een diner of een diner met een groep?";
    return "Welke behandeling wil je in het schoonheidssalon?";
  }
  return "Wanneer wil je terecht: zo snel mogelijk, vandaag, morgen of deze week?";
}

function quickRepliesFor(state: AiState): string[] {
  if (!state.category) return ["Kapper", "Restaurant", "Schoonheidssalon"];
  if (!state.templateId) {
    const cat = CATEGORIES.find((c) => c.id === state.category);
    return cat ? cat.templates.map((t) => t.label) : [];
  }
  if (!state.timing) return ["Zo snel mogelijk", "Vandaag", "Morgen", "Overmorgen", "Deze week"];
  return [];
}

/** Behandelt één beurt van een beheer-gesprek (annuleren of verzetten).
 *  Geeft het antwoord, eventuele quick replies en de nieuwe chat-status
 *  terug. Het boeken van een nieuwe afspraak gebeurt hier nooit: deze
 *  functie draait alleen als state.manage gezet is. */
async function handleManageChat(
  db: Db,
  state: AiState,
  lastUserText: string,
): Promise<{ message: string; quickReplies: string[]; state: AiState }> {
  const nowMs = Date.now();

  // 1. Bevestiging van een voorgesteld verzetmoment ("ja" / "nee").
  if (state.pendingReschedule) {
    const pending = state.pendingReschedule;
    if (isAffirmative(lastUserText)) {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, pending.bookingId));
      const booking = rows[0];
      if (!booking || booking.status !== "confirmed") {
        return {
          message: "Die boeking bestaat niet meer of is al geannuleerd.",
          quickReplies: [],
          state: freshAiState,
        };
      }
      const spec = await bookingSlotSpec(db, booking);
      const biz = spec.biz;
      try {
        checkMoveAllowed(biz, booking);
      } catch (err) {
        return {
          message: err instanceof Error ? err.message : "Verzetten is niet gelukt.",
          quickReplies: [],
          state: freshAiState,
        };
      }
      // Controleer dat het voorgestelde slot nog steeds vrij is.
      const availability = await loadAvailability(db, [biz.id], nowMs);
      const avail = availability.get(biz.id);
      const staffData = await loadStaffData(db, [biz.id]);
      const dateStr = dateStrOf(brusselsDateOf(pending.startsAtMs));
      const data = avail ? bizDataForStaffIds(avail, spec.staffIds, staffData) : null;
      const slot =
        data && avail
          ? slotsFor(
              data,
              spec.durationMin,
              dateStr,
              avail.bookings.filter((b) => b.id !== booking.id),
              avail.blocked,
              nowMs,
              pending.staffId ?? booking.staffId ?? undefined,
            ).find((s) => s.startsAtMs === pending.startsAtMs)
          : undefined;
      if (!slot || slot.freeSeats <= 0) {
        return {
          message:
            "Die plek is intussen bezet geraakt. Naar wanneer wil je je afspraak dan verzetten? Bijvoorbeeld: morgen om 16 uur.",
          quickReplies: [],
          state: { ...state, pendingReschedule: null },
        };
      }
      // Medewerkerwissel (batch 7): het voorstel bewaarde de nieuwe
      // medewerker; die gaat mee in de verplaatsing.
      const staff =
        pending.staffId !== null
          ? { id: pending.staffId, name: pending.staffName ?? "" }
          : booking.staffId !== null
            ? { id: booking.staffId, name: booking.staffName }
            : slot.staffId !== null
              ? { id: slot.staffId, name: slot.staffName ?? "" }
              : null;
      await moveBooking(db, booking, pending.startsAtMs, staff);
      const movedToStaff =
        pending.staffId !== null && pending.staffId !== booking.staffId && pending.staffName
          ? ` bij ${pending.staffName}`
          : "";
      return {
        message: `Gelukt — je afspraak bij ${biz.name} staat nu op ${nlDateTimeLabel(pending.startsAtMs)}${movedToStaff} (${spec.label.toLowerCase()}). Je referentiecode blijft ${booking.referenceCode ?? "dezelfde"}.`,
        quickReplies: [],
        state: freshAiState,
      };
    }
    if (isNegative(lastUserText)) {
      return {
        message: "Oké, ik verzet niets. Naar wanneer wil je je afspraak dan verzetten?",
        quickReplies: [],
        state: { ...state, pendingReschedule: null },
      };
    }
    // Geen ja/nee: de gebruiker geeft een nieuw doel — val door met een
    // gewiste pending, zodat stap 4 hieronder dat doel opzoekt.
    state = { ...state, pendingReschedule: null };
  }

  // Doel van de verzetting uit dit bericht, samengevoegd met het bewaarde
  // doel uit een eerdere beurt (doel en code komen vaak in aparte
  // berichten). Een nieuw doel overschrijft alleen de velden die het zelf
  // noemt.
  const targetNow = targetFromText(lastUserText, nowMs);
  if (
    targetNow.onlyDateStr !== undefined ||
    targetNow.dateList !== undefined ||
    targetNow.afterMin !== null ||
    targetNow.beforeMin !== null
  ) {
    // Een nieuwe dag wist een oude datumsreeks en omgekeerd; een nieuw
    // uur wist de oude dag niet (doel en code komen vaak apart).
    state = {
      ...state,
      manageTarget: {
        onlyDateStr:
          targetNow.onlyDateStr !== undefined
            ? targetNow.onlyDateStr
            : targetNow.dateList !== undefined
              ? null
              : (state.manageTarget?.onlyDateStr ?? null),
        dateList:
          targetNow.dateList !== undefined
            ? targetNow.dateList
            : targetNow.onlyDateStr !== undefined
              ? null
              : (state.manageTarget?.dateList ?? null),
        afterMin: targetNow.afterMin ?? state.manageTarget?.afterMin ?? null,
        beforeMin: targetNow.beforeMin ?? state.manageTarget?.beforeMin ?? null,
      },
    };
  }

  // 2. Boeking opzoeken via referentiecode of telefoonnummer.
  let booking: BookingRow | null = null;
  if (state.refCode) {
    const rows = await db
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.referenceCode, state.refCode));
    const row = rows[0];
    if (!row) {
      return {
        message: `Ik vind geen boeking met referentiecode ${state.refCode}. Controleer de code in je bevestiging, of geef het telefoonnummer waarmee je boekte.`,
        quickReplies: [],
        state: { ...state, refCode: null },
      };
    }
    if (row.status !== "confirmed") {
      return { message: "Deze boeking is al geannuleerd.", quickReplies: [], state: freshAiState };
    }
    booking = row;
  } else if (state.managePhone) {
    const rows = await db
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.customerPhone, state.managePhone))
      .orderBy(asc(schema.bookings.startsAt));
    const upcoming = rows.filter((r) => r.status === "confirmed" && r.startsAt >= nowMs);
    if (upcoming.length === 0) {
      return {
        message:
          "Ik vind geen komende boeking op dit telefoonnummer. Controleer het nummer, of geef je referentiecode.",
        quickReplies: [],
        state: { ...state, managePhone: null },
      };
    }
    booking = upcoming[0]!;
  } else {
    return {
      message:
        "Wat is de referentiecode van je boeking? Die vind je in je bevestiging. Of geef het telefoonnummer waarmee je boekte.",
      quickReplies: [],
      state,
    };
  }

  // 3. Annuleren (met dezelfde 24-uursregel als de knop in "Mijn boekingen").
  if (state.manage === "cancel") {
    const biz = await requireBusiness(db, booking.businessId);
    if (nowMs > booking.startsAt - biz.cancelHours * 3600_000) {
      return {
        message: `Annuleren kan tot ${biz.cancelHours} uur vooraf. Je boeking is te dichtbij om nog gratis te annuleren — neem contact op met de zaak.`,
        quickReplies: [],
        state: freshAiState,
      };
    }
    await db
      .update(schema.bookings)
      .set({ status: "cancelled", cancelledBy: "customer" })
      .where(eq(schema.bookings.id, booking.id));
    return {
      message: `Je boeking bij ${biz.name} op ${nlDateTimeLabel(booking.startsAt)} (${booking.serviceLabel.toLowerCase()}) is geannuleerd.`,
      quickReplies: [],
      state: freshAiState,
    };
  }

  // 4. Verzetten: doel uit dit bericht, eerste vrije slot voorstellen.
  const spec = await bookingSlotSpec(db, booking);
  const biz = spec.biz;
  try {
    checkMoveAllowed(biz, booking);
  } catch (err) {
    return {
      message: err instanceof Error ? err.message : "Verzetten is niet gelukt.",
      quickReplies: [],
      state: freshAiState,
    };
  }
  // Medewerkerwissel bij het verzetten (batch 7): de naam uit dit
  // bericht ("verzet naar Emma") of de bewaarde hint (LLM) oplossen
  // tegen de medewerkers van deze zaak. De hint uit de regels of de LLM
  // geldt alleen als de naam ook echt in dit bericht staat — een oude
  // medewerkerskeuze uit een eerdere boekingsbeurt mag hier niet
  // doorwerken. Een bewaarde manageStaffId (uit een eerdere beurt van
  // déze beheerflow) blijft wel gelden. Een naam die geen medewerker
  // van deze zaak is, wordt stil genegeerd: de verzetting gaat dan door
  // met de oorspronkelijke medewerker.
  const staffDataForManage = await loadStaffData(db, [booking.businessId]);
  const bizStaff = (staffDataForManage.staffByBusiness.get(booking.businessId) ?? []).filter((s) => s.active);
  const firstNames = bizStaff.map((s) => s.name.split(" ")[0]!);
  const hint =
    parseManageStaffHint(lastUserText, firstNames) ??
    (state.staffNameHint && normalizeText(lastUserText).includes(state.staffNameHint)
      ? state.staffNameHint
      : null);
  let manageStaff: StaffRow | null = null;
  if (hint) {
    manageStaff = bizStaff.find((s) => normalizeText(s.name.split(" ")[0]!) === hint) ?? null;
  } else if (state.manageStaffId !== null) {
    manageStaff = bizStaff.find((s) => s.id === state.manageStaffId) ?? null;
  }
  if (manageStaff) {
    state = { ...state, manageStaffId: manageStaff.id, manageStaffName: manageStaff.name };
  }
  // De nieuwe medewerker moet de dienst kunnen uitvoeren; anders een
  // nette fout en de wissel wordt gewist zodat de klant opnieuw kan
  // kiezen.
  if (state.manageStaffId !== null && !canStaffDoService(spec.staffIds, state.manageStaffId)) {
    const name = state.manageStaffName ?? "Deze medewerker";
    return {
      message: `${name} voert ${spec.label.toLowerCase()} niet uit. Kies een andere medewerker of een ander moment.`,
      quickReplies: [],
      state: { ...state, manageStaffId: null, manageStaffName: null },
    };
  }
  const target = state.manageTarget ?? { onlyDateStr: null, dateList: null, afterMin: null, beforeMin: null };
  const dateStrs = target.dateList ?? (target.onlyDateStr ? [target.onlyDateStr] : undefined);
  const onlyDateStr = target.onlyDateStr ?? undefined;
  const afterMin = target.afterMin;
  const beforeMin = target.beforeMin;
  if (!onlyDateStr && !dateStrs && afterMin === null && beforeMin === null) {
    return {
      message:
        "Naar wanneer wil je je afspraak verzetten? Bijvoorbeeld: morgen om 16 uur, of vrijdag in de voormiddag.",
      quickReplies: [],
      state,
    };
  }
  const slot = await firstSlotForBooking(
    db,
    booking,
    spec,
    nowMs,
    dateStrs,
    {
      afterMin,
      beforeMin,
    },
    state.manageStaffId ?? undefined,
  );
  if (!slot) {
    const whenText = onlyDateStr ? `op ${nlDateLabel(onlyDateStr)}` : "de komende twee weken";
    const staffPart =
      state.manageStaffId !== null && state.manageStaffName ? ` bij ${state.manageStaffName}` : "";
    return {
      message: `Er is ${whenText} helaas geen vrije plek voor ${spec.label.toLowerCase()}${staffPart}${formatTimeWindow({ afterMin, beforeMin })}. Wil je een ander moment proberen?`,
      quickReplies: [],
      state,
    };
  }
  const staffPart =
    state.manageStaffId !== null && state.manageStaffId !== booking.staffId && slot.staffName
      ? ` bij ${slot.staffName}`
      : "";
  return {
    message: `Ik heb een vrije plek gevonden: ${biz.name} op ${nlDateTimeLabel(slot.startsAtMs)}${staffPart} voor ${spec.label.toLowerCase()}. Zal ik je boeking daarnaar verzetten? Antwoord met "ja" om te bevestigen.`,
    quickReplies: ["Ja", "Nee"],
    state: {
      ...state,
      pendingReschedule: {
        bookingId: booking.id,
        startsAtMs: slot.startsAtMs,
        businessName: biz.name,
        serviceLabel: spec.label,
        staffId: state.manageStaffId,
        staffName: state.manageStaffName,
      },
    },
  };
}

// --- Actions ------------------------------------------------------------------

const hoursInput = z
  .array(
    z.object({
      weekday: z.number().int().min(0).max(6),
      open: z.string().regex(/^\d{2}:\d{2}$/),
      close: z.string().regex(/^\d{2}:\d{2}$/),
      breakStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      breakEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    }),
  )
  .max(28);

/** A break is valid only when both times are given and strictly inside the window. */
function validateBreaks(hours: { open: string; close: string; breakStart?: string; breakEnd?: string }[]): void {
  for (const h of hours) {
    const hasStart = h.breakStart !== undefined;
    const hasEnd = h.breakEnd !== undefined;
    if (hasStart !== hasEnd) {
      throw new Error("Een pauze heeft zowel een begin- als een einduur nodig.");
    }
    const bsStr = h.breakStart;
    const beStr = h.breakEnd;
    if (bsStr !== undefined && beStr !== undefined) {
      const open = parseHm(h.open);
      const close = parseHm(h.close);
      const bs = parseHm(bsStr);
      const be = parseHm(beStr);
      if (!(open < bs && bs < be && be < close)) {
        throw new Error("De pauze moet strikt binnen de openingstijden liggen.");
      }
    }
  }
}

const serviceInput = z.object({
  templateId: z.string().max(40).nullable().optional(),
  label: z.string().trim().min(1).max(80),
  durationMin: z.number().int().min(10).max(480),
  priceCents: z.number().int().min(0).max(100000).nullable().optional(),
  bufferMin: z.number().int().min(0).max(60).nullable().optional(),
});

const authFields = {
  businessId: z.number().int().positive(),
  accessCode: z.string().min(1).max(64),
};

// --- Publiek / klant ----------------------------------------------------------

/** Controleert het aantal personen tegen het maximum van de zaak.
 *  Meer personen dan het maximum kunnen niet online boeken; de klant
 *  krijgt dan een nette melding om te bellen. Geeft de foutmelding
 *  terug, of null als het aantal in orde is. */
export function partySizeError(biz: BusinessRow, partySize: number | null | undefined): string | null {
  if (partySize === null || partySize === undefined) return null;
  if (partySize > biz.maxPartySize) {
    return biz.phone
      ? `Voor meer dan ${biz.maxPartySize} personen kan je niet online boeken. Bel de zaak even op ${biz.phone}.`
      : `Voor meer dan ${biz.maxPartySize} personen kan je niet online boeken. Neem contact op met de zaak.`;
  }
  return null;
}

const getCatalogRequest = z.object({});

async function getCatalog(db: Db, rawArgs: unknown) {
  getCatalogRequest.parse(rawArgs);
  const rows = await db
    .select()
    .from(schema.businesses)
    .where(eq(schema.businesses.status, "actief"));
  const cities = [...new Set(rows.map((b) => b.city.trim()).filter((c) => c !== ""))].sort((a, b) =>
    a.localeCompare(b, "nl"),
  );
  return {
    cities,
    categories: CATEGORIES.map((c) => ({
      id: c.id,
      label: c.label,
      tagline: c.tagline,
      businessCount: rows.filter((b) => b.category === c.id).length,
      templates: c.templates,
    })),
  };
}

const findEarliestRequest = z.object({ category: categoryId, templateId: z.string().min(1).max(40) });

async function findEarliest(db: Db, rawArgs: unknown) {
  const args = findEarliestRequest.parse(rawArgs);
  if (!getTemplate(args.category, args.templateId)) {
    throw new Error("Onbekende behandeling. Kies opnieuw wat je wil boeken.");
  }
  const best = await findEarliestCandidate(db, args.category, args.templateId, Date.now());
  if (!best) return { match: null };
  // Prijs na korting op de dag van het voorgestelde slot.
  const promos = await loadPromotions(db, [best.avail.biz.id]);
  const slotDate = dateStrOf(brusselsDateOf(best.slotMs));
  return {
    match: {
      businessId: best.avail.biz.id,
      businessName: best.avail.biz.name,
      businessAddress: best.avail.biz.address,
      serviceId: best.service.id,
      serviceLabel: best.service.label,
      durationMin: best.service.durationMin,
      priceCents: discountedPriceCents(
        best.service.priceCents,
        promos.get(best.avail.biz.id) ?? [],
        best.service.id,
        slotDate,
      ),
      startsAtMs: best.slotMs,
      staffId: best.staffId,
      staffName: best.staffName,
    },
  };
}

const listBusinessesRequest = z.object({
  category: categoryId,
  templateId: z.string().min(1).max(40).optional(),
  city: z.string().trim().min(1).max(80).optional(),
  maxPriceCents: z.number().int().min(0).optional(),
  minRating: z.number().min(0).max(5).optional(),
  onlyFirstFree: z.boolean().optional(),
  /** Vrij zoeken op naam (deelnaam, bv. "Voorbeeld"). */
  query: z.string().trim().min(1).max(80).optional(),
});

/** Pure regel voor naamzoeken: de genormaliseerde zoekopdracht moet als
 *  deeltekst in de genormaliseerde zaaknaam voorkomen, óf één woord van
 *  de naam mag er hooguit één tikfout van verschillen ("Voorbeel" vindt
 *  "Voorbeeld"). Hoofdletterongevoelig en zonder accenten. */
export function matchesNameQuery(name: string, query: string): boolean {
  const q = normalizeText(query.trim());
  if (!q) return true;
  const n = normalizeText(name);
  if (n.includes(q)) return true;
  // Tikfouttolerantie per woord (alleen woorden van 4+ letters, net als
  // bij de chat): één tikfout telt mee, een losse letter niet.
  const qWords = q.split(/\s+/).filter((w) => w.length >= 4);
  if (qWords.length === 0) return false;
  const nWords = n.split(/\s+/);
  return qWords.every((qw) => nWords.some((nw) => levenshtein(qw, nw) <= 1));
}

async function listBusinesses(db: Db, rawArgs: unknown) {
  const args = listBusinessesRequest.parse(rawArgs);
  const nowMs = Date.now();
  const bizRows = await db
    .select()
    .from(schema.businesses)
    .where(and(eq(schema.businesses.category, args.category), eq(schema.businesses.status, "actief")));
  const services = await activeServices(db, bizRows.map((b) => b.id));
  const availability = await loadAvailability(db, bizRows.map((b) => b.id), nowMs);
  const staffData = await loadStaffData(db, bizRows.map((b) => b.id));
  const stats = await reviewStats(db, bizRows.map((b) => b.id));
  const promosByBiz = await loadPromotions(db, bizRows.map((b) => b.id));
  const todayStr = dateStrOf(brusselsDateOf(nowMs));
  const serviceLabelById = new Map(services.map((s) => [s.id, s.label]));
  const out = bizRows.map((biz) => {
    const own = services.filter((s) => s.businessId === biz.id);
    const relevant = args.templateId ? own.filter((s) => s.templateId === args.templateId) : own;
    const avail = availability.get(biz.id);
    let nextSlotMs: number | null = null;
    if (avail) {
      for (const svc of relevant) {
        const data = bizDataForService(avail, svc, staffData);
        const slot = firstFreeSlot(data, svc.durationMin, avail.bookings, avail.blocked, nowMs);
        if (slot && (nextSlotMs === null || slot.startsAtMs < nextSlotMs)) nextSlotMs = slot.startsAtMs;
      }
    }
    const stat = stats.get(biz.id) ?? { ratingAvg: null, reviewCount: 0 };
    return {
      id: biz.id,
      name: biz.name,
      address: biz.address,
      blurb: biz.blurb,
      seats: biz.seats,
      city: biz.city,
      postcode: biz.postcode,
      ratingAvg: stat.ratingAvg,
      reviewCount: stat.reviewCount,
      nextSlotMs,
      services: own.map((s) => toServiceOut(s, staffIdsForService(s.id, staffData))),
      // Acties die vandaag gelden (voor minstens één dienst van deze zaak).
      promotions: (promosByBiz.get(biz.id) ?? [])
        .filter((p) => own.some((s) => promotionAppliesTo(p, s.id, todayStr)))
        .map((p) =>
          toPromotionOut(p, p.serviceId !== null ? serviceLabelById.get(p.serviceId) ?? null : null),
        ),
    };
  });
  const filtered = out.filter((b) => {
    if (args.city !== undefined && b.city !== args.city) return false;
    if (args.query !== undefined && !matchesNameQuery(b.name, args.query)) return false;
    if (args.maxPriceCents !== undefined) {
      const priced = b.services.filter((s) => s.priceCents !== null);
      if (!priced.some((s) => (s.priceCents ?? Number.MAX_SAFE_INTEGER) <= args.maxPriceCents!)) return false;
    }
    if (args.minRating !== undefined && (b.ratingAvg === null || b.ratingAvg < args.minRating)) return false;
    if (args.onlyFirstFree && b.nextSlotMs === null) return false;
    return true;
  });
  filtered.sort(
    (a, b) => (a.nextSlotMs ?? Number.MAX_SAFE_INTEGER) - (b.nextSlotMs ?? Number.MAX_SAFE_INTEGER),
  );
  return { businesses: filtered };
}

const getBusinessRequest = z.object({ businessId: z.number().int().positive() });

async function getBusiness(db: Db, rawArgs: unknown) {
  const args = getBusinessRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  return getBusinessData(db, biz);
}

const getBusinessBySlugRequest = z.object({ slug: z.string().trim().min(1).max(60) });

/** Zelfde detail als getBusiness, maar op slug: de eigen boekingslink
 *  van een zaak (`/?zaak=<slug>`) opent zo rechtstreeks haar pagina. */
async function getBusinessBySlug(db: Db, rawArgs: unknown) {
  const args = getBusinessBySlugRequest.parse(rawArgs);
  const rows = await db.select().from(schema.businesses).where(eq(schema.businesses.slug, args.slug));
  const biz = rows[0];
  if (!biz) throw new Error("Zaak niet gevonden.");
  return getBusinessData(db, biz);
}

/** Volledige zaakpagina-data voor één zaak (diensten, medewerkers,
 *  openingsuren, foto's, acties, reviews + reacties). */
async function getBusinessData(db: Db, biz: BusinessRow) {
  const svcRows = await db
    .select()
    .from(schema.services)
    .where(and(eq(schema.services.businessId, biz.id), eq(schema.services.active, true)));
  const staffData = await loadStaffData(db, [biz.id]);
  const hourRows = await db
    .select()
    .from(schema.openingHours)
    .where(eq(schema.openingHours.businessId, biz.id))
    .orderBy(asc(schema.openingHours.weekday), asc(schema.openingHours.openMin));
  const reviewRows = await db
    .select()
    .from(schema.reviews)
    .where(eq(schema.reviews.businessId, biz.id))
    .orderBy(desc(schema.reviews.createdAt))
    .limit(20);
  const photoRows = await db
    .select()
    .from(schema.businessPhotos)
    .where(eq(schema.businessPhotos.businessId, biz.id))
    .orderBy(asc(schema.businessPhotos.createdAt));
  const promoRows = await db
    .select()
    .from(schema.promotions)
    .where(eq(schema.promotions.businessId, biz.id))
    .orderBy(asc(schema.promotions.startDate));
  const replyRows =
    reviewRows.length > 0
      ? await db
          .select()
          .from(schema.reviewReplies)
          .where(inArray(schema.reviewReplies.reviewId, reviewRows.map((r) => r.id)))
      : [];
  const replyByReview = new Map(replyRows.map((r) => [r.reviewId, r]));
  const todayStr = dateStrOf(brusselsDateOf(Date.now()));
  const stats = await reviewStats(db, [biz.id]);
  const stat = stats.get(biz.id) ?? { ratingAvg: null, reviewCount: 0 };
  const staff = (staffData.staffByBusiness.get(biz.id) ?? [])
    .filter((s) => s.active)
    .map(toStaffOut);
  // Pakketten van deze vestiging (batch 6), met hun diensten; alleen
  // actieve pakketten op de klantpagina.
  const packageRows = await db
    .select()
    .from(schema.packages)
    .where(and(eq(schema.packages.businessId, biz.id), eq(schema.packages.active, true)))
    .orderBy(asc(schema.packages.createdAt));
  const packageLinks =
    packageRows.length > 0
      ? await db
          .select()
          .from(schema.packageServices)
          .where(inArray(schema.packageServices.packageId, packageRows.map((p) => p.id)))
      : [];
  const packages = packageRows.map((p) =>
    toPackageOut(
      p,
      svcRows.filter((s) => packageLinks.some((l) => l.packageId === p.id && l.serviceId === s.id)),
    ),
  );
  // Hoe druk is het nu (batch 6): momentopname van vandaag.
  const busyLevel = await busyLevelFor(db, biz, Date.now());
  return {
    business: { ...toBusinessOut(biz), ratingAvg: stat.ratingAvg, reviewCount: stat.reviewCount },
    services: svcRows.map((s) => toServiceOut(s, staffIdsForService(s.id, staffData))),
    packages,
    busyLevel,
    staff,
    hours: hourRows.map((h) => ({
      weekday: h.weekday,
      open: hmOf(h.openMin),
      close: hmOf(h.closeMin),
      breakStart: h.breakStartMin !== null ? hmOf(h.breakStartMin) : null,
      breakEnd: h.breakEndMin !== null ? hmOf(h.breakEndMin) : null,
    })),
    photos: photoRows.map((p) => ({ id: p.id, dataUri: p.dataUri, createdAtMs: p.createdAt })),
    // Acties die nog niet verlopen zijn (ook toekomstige); de klant ziet
    // per gekozen dag welke actie dan geldt.
    promotions: promoRows
      .filter((p) => p.endDate >= todayStr)
      .map((p) =>
        toPromotionOut(
          p,
          p.serviceId !== null ? svcRows.find((s) => s.id === p.serviceId)?.label ?? null : null,
        ),
      ),
    reviews: reviewRows.map((r) => {
      const reply = replyByReview.get(r.id);
      return {
        id: r.id,
        rating: r.rating,
        text: r.text,
        customerName: r.customerName,
        createdAtMs: r.createdAt,
        reply: reply ? { text: reply.text, createdAtMs: reply.createdAt } : null,
      };
    }),
  };
}

const getSlotsRequest = z.object({
  businessId: z.number().int().positive(),
  /** Dienst (of pakket, zie packageId): precies één van beide. */
  serviceId: z.number().int().positive().optional(),
  packageId: z.number().int().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  staffId: z.number().int().positive().optional(),
});

async function getSlots(db: Db, rawArgs: unknown) {
  const args = getSlotsRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
  if ((args.serviceId === undefined) === (args.packageId === undefined)) {
    throw new Error("Kies één dienst of één pakket.");
  }
  const nowMs = Date.now();
  const today = dateStrOf(brusselsDateOf(nowMs));
  if (args.date < today || args.date > addDays(today, HORIZON_DAYS - 1)) {
    throw new Error("Kies een datum binnen de komende twee weken.");
  }
  await materializeRecurring(db, [biz.id], nowMs);
  const availability = await loadAvailability(db, [biz.id], nowMs);
  const avail = availability.get(biz.id);
  if (!avail) throw new Error("Zaak niet gevonden.");
  const staffData = await loadStaffData(db, [biz.id]);
  let durationMin: number;
  let data: BizData;
  if (args.packageId !== undefined) {
    // Pakket (batch 6): één boeking met de pakketduur; alleen
    // medewerkers die alle diensten van het pakket uitvoeren.
    const { pkg, services } = await loadPackage(db, biz.id, args.packageId);
    const eligible = packageEligibleStaffIds(services, staffData);
    if (eligible !== null && eligible.length === 0) {
      throw new Error("Geen medewerker voert alle diensten van dit pakket uit.");
    }
    if (args.staffId !== undefined && eligible !== null && !eligible.includes(args.staffId)) {
      throw new Error("Deze medewerker voert niet alle diensten van dit pakket uit.");
    }
    durationMin = pkg.durationMin;
    data = bizDataForPackage(avail, services, staffData);
  } else {
    const serviceId = args.serviceId;
    if (serviceId === undefined) throw new Error("Kies één dienst of één pakket.");
    const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, serviceId));
    const svc = svcRows[0];
    if (!svc || svc.businessId !== biz.id || !svc.active) throw new Error("Onbekende dienst bij deze zaak.");
    if (args.staffId !== undefined) {
      await requireStaff(db, biz.id, args.staffId);
      const linkedIds = staffData.serviceStaffIds.get(svc.id) ?? [];
      if (linkedIds.length > 0 && !linkedIds.includes(args.staffId)) {
        throw new Error("Deze medewerker voert deze dienst niet uit.");
      }
    }
    durationMin = svc.durationMin;
    data = bizDataForService(avail, svc, staffData);
  }
  const slots = slotsFor(data, durationMin, args.date, avail.bookings, avail.blocked, nowMs, args.staffId);
  return {
    slots: slots.map((s) => ({
      startsAtMs: s.startsAtMs,
      totalSeats: s.totalSeats,
      freeSeats: s.freeSeats,
      staffId: s.staffId,
      staffName: s.staffName,
    })),
  };
}

const bookEarliestRequest = z.object({
  category: categoryId,
  templateId: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(6).max(24),
  staffId: z.number().int().positive().optional(),
  /** Aantal personen (restaurants; null = niet opgegeven). */
  partySize: z.number().int().min(1).max(50).optional(),
  /** Wens van de klant bij de boeking ("graag geen föhn", …). */
  wish: z.string().trim().max(200).optional(),
  /** Naam van de persoon voor wie deze boeking is (batch 6). */
  bookedFor: z.string().trim().max(80).optional(),
});

async function bookEarliest(db: Db, rawArgs: unknown) {
  const args = bookEarliestRequest.parse(rawArgs);
  if (!getTemplate(args.category, args.templateId)) {
    throw new Error("Onbekende behandeling. Kies opnieuw wat je wil boeken.");
  }
  const best = await findEarliestCandidate(db, args.category, args.templateId, Date.now(), undefined, args.staffId);
  if (!best) {
    throw new Error("Er is de komende twee weken nergens een vrije plek. Probeer later opnieuw.");
  }
  const err = partySizeError(best.avail.biz, args.partySize);
  if (err) throw new Error(err);
  const staff =
    best.staffId !== null ? { id: best.staffId, name: best.staffName ?? "" } : null;
  const booking = await insertBooking(
    db,
    best.avail.biz,
    best.service,
    best.slotMs,
    args.name,
    args.phone,
    staff,
    null,
    args.partySize ?? null,
    args.wish ?? null,
    null,
    args.bookedFor ?? null,
  );
  return { booking, noShowWarning: await noShowWarningFor(db, best.avail.biz.id, args.phone) };
}

const bookSlotRequest = z.object({
  businessId: z.number().int().positive(),
  /** Dienst (of pakket, zie packageId): precies één van beide. */
  serviceId: z.number().int().positive().optional(),
  packageId: z.number().int().positive().optional(),
  startsAtMs: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(6).max(24),
  staffId: z.number().int().positive().optional(),
  /** Aantal personen (restaurants; null = niet opgegeven). */
  partySize: z.number().int().min(1).max(50).optional(),
  /** Wens van de klant bij de boeking ("graag geen föhn", …). */
  wish: z.string().trim().max(200).optional(),
  /** Naam van de persoon voor wie deze boeking is (batch 6). */
  bookedFor: z.string().trim().max(80).optional(),
});

async function bookSlot(db: Db, rawArgs: unknown) {
  const args = bookSlotRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
  const err = partySizeError(biz, args.partySize);
  if (err) throw new Error(err);
  if ((args.serviceId === undefined) === (args.packageId === undefined)) {
    throw new Error("Kies één dienst of één pakket.");
  }
  const nowMs = Date.now();
  await materializeRecurring(db, [biz.id], nowMs);
  const availability = await loadAvailability(db, [biz.id], nowMs);
  const avail = availability.get(biz.id);
  if (!avail) throw new Error("Zaak niet gevonden.");
  const staffData = await loadStaffData(db, [biz.id]);
  let chosenStaff: { id: number; name: string } | null = null;
  let service: ServiceRow | null = null;
  let pkg: { id: number; label: string; durationMin: number; priceCents: number | null } | null = null;
  let durationMin: number;
  let data: BizData;
  if (args.packageId !== undefined) {
    // Pakket (batch 6): één boeking met de pakketduur en -prijs.
    const loaded = await loadPackage(db, biz.id, args.packageId);
    const eligible = packageEligibleStaffIds(loaded.services, staffData);
    if (eligible !== null && eligible.length === 0) {
      throw new Error("Geen medewerker voert alle diensten van dit pakket uit.");
    }
    if (args.staffId !== undefined) {
      const member = await requireStaff(db, biz.id, args.staffId);
      if (eligible !== null && !eligible.includes(args.staffId)) {
        throw new Error("Deze medewerker voert niet alle diensten van dit pakket uit.");
      }
      chosenStaff = { id: member.id, name: member.name };
    }
    pkg = { id: loaded.pkg.id, label: loaded.pkg.label, durationMin: loaded.pkg.durationMin, priceCents: loaded.pkg.priceCents };
    durationMin = loaded.pkg.durationMin;
    data = bizDataForPackage(avail, loaded.services, staffData);
  } else {
    const serviceId = args.serviceId;
    if (serviceId === undefined) throw new Error("Kies één dienst of één pakket.");
    const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, serviceId));
    const svc = svcRows[0];
    if (!svc || svc.businessId !== biz.id || !svc.active) throw new Error("Onbekende dienst bij deze zaak.");
    if (args.staffId !== undefined) {
      const member = await requireStaff(db, biz.id, args.staffId);
      const linkedIds = staffData.serviceStaffIds.get(svc.id) ?? [];
      if (linkedIds.length > 0 && !linkedIds.includes(args.staffId)) {
        throw new Error("Deze medewerker voert deze dienst niet uit.");
      }
      chosenStaff = { id: member.id, name: member.name };
    }
    service = svc;
    durationMin = svc.durationMin;
    data = bizDataForService(avail, svc, staffData);
  }
  const dateStr = dateStrOf(brusselsDateOf(args.startsAtMs));
  const slot = slotsFor(data, durationMin, dateStr, avail.bookings, avail.blocked, nowMs, args.staffId).find(
    (s) => s.startsAtMs === args.startsAtMs,
  );
  if (!slot) throw new Error("Dat tijdstip bestaat niet (meer). Kies een ander moment.");
  if (slot.freeSeats <= 0) throw new Error("Dat tijdstip is net volzet. Kies een ander moment.");
  if (!chosenStaff) {
    if (slot.staffId !== null) chosenStaff = { id: slot.staffId, name: slot.staffName ?? "" };
  }
  const booking = await insertBooking(
    db,
    biz,
    service,
    args.startsAtMs,
    args.name,
    args.phone,
    chosenStaff,
    null,
    args.partySize ?? null,
    args.wish ?? null,
    pkg,
    args.bookedFor ?? null,
  );
  return { booking, noShowWarning: await noShowWarningFor(db, biz.id, args.phone) };
}

const rebookBookingRequest = z.object({
  bookingId: z.number().int().positive(),
  phone: z.string().trim().min(6).max(24),
});

/** Boekt dezelfde zaak, dienst of pakket en (als die er was) medewerker
 *  opnieuw, op het eerstvolgende vrije slot. Is de dienst, het pakket
 *  of de medewerker intussen verdwenen, dan komt er een nette fout in
 *  plaats van een foute boeking. Het aantal personen en de naam van de
 *  persoon voor wie geboekt werd, worden meegenomen. */
async function rebookBooking(db: Db, rawArgs: unknown) {
  const args = rebookBookingRequest.parse(rawArgs);
  const old = await findBookingForCustomer(db, {
    bookingId: args.bookingId,
    phone: args.phone,
    // Opnieuw boeken mag ook vanaf een geannuleerde boeking: de knop
    // staat in "Mijn boekingen" juist bij geannuleerde boekingen.
    allowCancelled: true,
  });
  const spec = await bookingSlotSpec(db, old);
  const biz = spec.biz;
  if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
  const err = partySizeError(biz, old.partySize);
  if (err) throw new Error(err);
  let staff: { id: number; name: string } | null = null;
  let staffId: number | undefined;
  if (old.staffId !== null) {
    let member: StaffRow;
    try {
      member = await requireStaff(db, biz.id, old.staffId);
    } catch {
      throw new Error(
        `${old.staffName.split(" ")[0] || "De medewerker"} werkt hier niet meer. Boek opnieuw via de zaakpagina om een andere medewerker te kiezen.`,
      );
    }
    if (spec.staffIds !== null && !spec.staffIds.includes(member.id)) {
      throw new Error(
        `${member.name.split(" ")[0]} voert ${spec.label.toLowerCase()} niet meer uit. Boek opnieuw via de zaakpagina om een andere medewerker te kiezen.`,
      );
    }
    staff = { id: member.id, name: member.name };
    staffId = member.id;
  }
  const nowMs = Date.now();
  await materializeRecurring(db, [biz.id], nowMs);
  const availability = await loadAvailability(db, [biz.id], nowMs);
  const avail = availability.get(biz.id);
  if (!avail) throw new Error("Zaak niet gevonden.");
  const staffData = await loadStaffData(db, [biz.id]);
  const data = bizDataForStaffIds(avail, spec.staffIds, staffData);
  const slot = firstFreeSlot(data, spec.durationMin, avail.bookings, avail.blocked, nowMs, undefined, staffId);
  if (!slot) {
    throw new Error(
      "Er is de komende twee weken geen vrije plek voor deze dienst. Probeer later opnieuw of kies een ander moment via de zaakpagina.",
    );
  }
  if (slot.staffId !== null && !staff) staff = { id: slot.staffId, name: slot.staffName ?? "" };
  const booking = await insertBooking(
    db,
    biz,
    spec.service,
    slot.startsAtMs,
    old.customerName,
    old.customerPhone,
    staff,
    null,
    old.partySize,
    old.wish || null,
    spec.pkg
      ? { id: spec.pkg.id, label: spec.pkg.label, durationMin: spec.pkg.durationMin, priceCents: spec.pkg.priceCents }
      : null,
    old.bookedForName || null,
  );
  return { booking, noShowWarning: await noShowWarningFor(db, biz.id, old.customerPhone) };
}

const myBookingsRequest = z.object({ phone: z.string().trim().min(6).max(24) });

async function myBookings(db: Db, rawArgs: unknown) {
  const args = myBookingsRequest.parse(rawArgs);
  const phone = normalizePhone(args.phone);
  // Terugkerende herhalingen die binnen de horizon vallen eerst concreet
  // maken, zodat de klant ze meteen in de lijst ziet.
  const seriesRows = await db
    .select()
    .from(schema.recurringBookings)
    .where(
      and(
        eq(schema.recurringBookings.customerPhone, phone),
        eq(schema.recurringBookings.status, "actief"),
      ),
    );
  await materializeRecurring(
    db,
    [...new Set(seriesRows.map((r) => r.businessId))],
    Date.now(),
  );
  const rows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.customerPhone, phone))
    .orderBy(asc(schema.bookings.startsAt));
  const reviewed = await reviewedBookingIds(
    db,
    rows.map((r) => r.id),
  );
  return { bookings: rows.map((r) => toBookingOut(r, reviewed.has(r.id))) };
}

const getBookingByRefRequest = z.object({ referenceCode: z.string().trim().min(1).max(20) });

async function getBookingByRef(db: Db, rawArgs: unknown) {
  const args = getBookingByRefRequest.parse(rawArgs);
  const rows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.referenceCode, args.referenceCode.toUpperCase()));
  const row = rows[0];
  if (!row) throw new Error("Boeking niet gevonden met deze referentiecode.");
  const reviewed = await reviewedBookingIds(db, [row.id]);
  return { booking: toBookingOut(row, reviewed.has(row.id)) };
}

const cancelMyBookingRequest = z.object({ id: z.number().int().positive(), phone: z.string().trim().min(6).max(24) });

async function cancelMyBooking(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = cancelMyBookingRequest.parse(rawArgs);
  const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, args.id));
  const row = rows[0];
  if (!row || row.customerPhone !== normalizePhone(args.phone)) {
    throw new Error("Boeking niet gevonden voor dit telefoonnummer.");
  }
  if (row.status === "cancelled") throw new Error("Deze boeking was al geannuleerd.");
  const biz = await requireBusiness(db, row.businessId);
  if (Date.now() > row.startsAt - biz.cancelHours * 3600_000) {
    throw new Error(
      `Gratis annuleren kan tot ${biz.cancelHours} uur vooraf. Neem contact op met de zaak.`,
    );
  }
  await db
    .update(schema.bookings)
    .set({ status: "cancelled", cancelledBy: "customer" })
    .where(eq(schema.bookings.id, args.id));
  return { ok: true as const };
}

// --- Afspraak verzetten ----------------------------------------------------------

/** Zoekt een bevestigde boeking via referentiecode, of via id + telefoon.
 *  Met allowCancelled mag de boeking ook geannuleerd zijn — dat is nodig
 *  voor opnieuw boeken: de knop staat juist bij geannuleerde boekingen,
 *  en een annulering moet een nieuwe boeking niet in de weg staan.
 *  Verzetten en annuleren blijven een bevestigde boeking eisen. */
export async function findBookingForCustomer(
  db: Db,
  args: { referenceCode?: string; bookingId?: number; phone?: string; allowCancelled?: boolean },
): Promise<BookingRow> {
  let row: BookingRow | undefined;
  if (args.referenceCode) {
    const rows = await db
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.referenceCode, args.referenceCode.toUpperCase()));
    row = rows[0];
    if (!row) throw new Error("Boeking niet gevonden met deze referentiecode.");
  } else if (args.bookingId !== undefined && args.phone) {
    const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, args.bookingId));
    row = rows[0];
    if (!row || row.customerPhone !== normalizePhone(args.phone)) {
      throw new Error("Boeking niet gevonden voor dit telefoonnummer.");
    }
  } else {
    throw new Error("Geef je referentiecode of telefoonnummer op.");
  }
  if (row.status !== "confirmed" && !args.allowCancelled) throw new Error("Deze boeking is al geannuleerd.");
  return row;
}

/** Laadt de zaak + dienst van een boeking, of gooit een Nederlandse fout. */
async function bookingService(db: Db, booking: BookingRow): Promise<{ biz: BusinessRow; service: ServiceRow }> {
  const biz = await requireBusiness(db, booking.businessId);
  if (booking.serviceId === null) {
    if (booking.packageId !== null) {
      throw new Error("Voor een pakket kan geen terugkerende afspraak worden aangemaakt. Boek het pakket telkens opnieuw via de zaakpagina.");
    }
    throw new Error("Deze boeking heeft geen dienst meer om te verzetten.");
  }
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, booking.serviceId));
  const service = svcRows[0];
  if (!service || service.businessId !== biz.id || !service.active) {
    throw new Error("De dienst van deze boeking bestaat niet meer bij deze zaak.");
  }
  return { biz, service };
}

/** Wat er nodig is om een slot te zoeken voor een bestaande boeking
 *  (verzetten, herboeken, chat-beheer): de duur en de medewerkers die
 *  de boeking kunnen uitvoeren. Voor een losse dienst: de gekoppelde
 *  medewerkers (null = stoel-gebaseerd). Voor een pakket (batch 6): de
 *  doorsnede van de medewerkers van alle diensten (null = geen
 *  beperking). */
export interface BookingSlotSpec {
  biz: BusinessRow;
  /** Dienst van de boeking (null bij een pakketboeking). */
  service: ServiceRow | null;
  /** Pakket van de boeking (null bij een losse dienst). */
  pkg: PackageRow | null;
  /** Diensten van het pakket (bij een pakketboeking), anders leeg. */
  packageServices: ServiceRow[];
  durationMin: number;
  /** Medewerkers die de boeking kunnen uitvoeren (null = iedereen). */
  staffIds: number[] | null;
  priceCents: number | null;
  label: string;
}

/** Pure regel: mag deze medewerker deze dienst uitvoeren? staffIds null
 *  = iedereen mag (stoel-gebaseerd), anders moet de medewerker erin
 *  zitten. Wordt gebruikt bij het verzetten naar een andere medewerker
 *  (batch 7) — in de API én in de chat. */
export function canStaffDoService(staffIds: number[] | null, staffId: number): boolean {
  return staffIds === null || staffIds.includes(staffId);
}

async function bookingSlotSpec(db: Db, booking: BookingRow): Promise<BookingSlotSpec> {
  const biz = await requireBusiness(db, booking.businessId);
  if (booking.serviceId !== null) {
    const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, booking.serviceId));
    const service = svcRows[0];
    if (!service || service.businessId !== biz.id || !service.active) {
      throw new Error("De dienst van deze boeking bestaat niet meer bij deze zaak.");
    }
    const staffData = await loadStaffData(db, [biz.id]);
    const linked = staffData.serviceStaffIds.get(service.id) ?? [];
    return {
      biz,
      service,
      pkg: null,
      packageServices: [],
      durationMin: service.durationMin,
      staffIds: linked.length > 0 ? linked : null,
      priceCents: service.priceCents,
      label: service.label,
    };
  }
  if (booking.packageId !== null) {
    const { pkg, services } = await loadPackage(db, biz.id, booking.packageId, true);
    const staffData = await loadStaffData(db, [biz.id]);
    const eligible = packageEligibleStaffIds(services, staffData);
    if (eligible !== null && eligible.length === 0) {
      throw new Error("Geen medewerker voert alle diensten van dit pakket meer uit. Neem contact op met de zaak.");
    }
    return {
      biz,
      service: null,
      pkg,
      packageServices: services,
      durationMin: pkg.durationMin,
      staffIds: eligible,
      priceCents: pkg.priceCents,
      label: pkg.label,
    };
  }
  throw new Error("Deze boeking heeft geen dienst meer om te verzetten.");
}

/** Dezelfde 24-uursregel als bij annuleren: te laat verzetten mag niet. */
function checkMoveAllowed(biz: BusinessRow, booking: BookingRow): void {
  if (Date.now() > booking.startsAt - biz.cancelHours * 3600_000) {
    throw new Error(`Verzetten kan tot ${biz.cancelHours} uur vooraf. Neem contact op met de zaak.`);
  }
}

/** Verplaatst een boeking naar een nieuw tijdstip. De referentiecode blijft
 *  dezelfde; het oude slot wordt daardoor meteen weer vrij. */
async function moveBooking(
  db: Db,
  booking: BookingRow,
  startsAtMs: number,
  staff: { id: number; name: string } | null,
): Promise<BookingRow> {
  const updated = await db
    .update(schema.bookings)
    .set({ startsAt: startsAtMs, staffId: staff?.id ?? null, staffName: staff?.name ?? "" })
    .where(eq(schema.bookings.id, booking.id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error("Verzetten is niet gelukt. Probeer het opnieuw.");
  return row;
}

/** Eerste vrije slot voor de zaak + dienst/pakket van een boeking,
 *  exclusief de boeking zelf (zodat het oude slot het nieuwe niet
 *  blokkeert). Houdt rekening met pauzes, buffers, medewerkers,
 *  blokkades en sluitingsdagen. Had de boeking een vaste medewerker,
 *  dan geldt die ook voor het nieuwe slot — tenzij de klant naar een
 *  andere medewerker wisselt (staffOverride, batch 7). dateStrs is een
 *  reeks dagen ("volgende week", "dit weekend"); zonder dagen geldt de
 *  hele horizon. */
async function firstSlotForBooking(
  db: Db,
  booking: BookingRow,
  spec: BookingSlotSpec,
  nowMs: number,
  dateStrs?: string[],
  timeWindow?: TimeWindow,
  staffOverride?: number,
): Promise<{ startsAtMs: number; staffId: number | null; staffName: string | null } | null> {
  const availability = await loadAvailability(db, [booking.businessId], nowMs);
  const avail = availability.get(booking.businessId);
  if (!avail) return null;
  const staffData = await loadStaffData(db, [booking.businessId]);
  const data = bizDataForStaffIds(avail, spec.staffIds, staffData);
  const bookings = avail.bookings.filter((b) => b.id !== booking.id);
  const slot = earliestSlotInDates(
    data,
    spec.durationMin,
    bookings,
    avail.blocked,
    nowMs,
    dateStrs,
    staffOverride !== undefined ? staffOverride : booking.staffId ?? undefined,
    timeWindow,
  );
  return slot ? { startsAtMs: slot.startsAtMs, staffId: slot.staffId, staffName: slot.staffName } : null;
}

const rescheduleBookingRequest = z.object({
  referenceCode: z.string().trim().min(1).max(20).optional(),
  bookingId: z.number().int().positive().optional(),
  phone: z.string().trim().min(6).max(24).optional(),
  startsAtMs: z.number().int().positive(),
  /** Nieuwe medewerker bij het verzetten (batch 7). Leeg = dezelfde
   *  medewerker als de oorspronkelijke boeking. */
  staffId: z.number().int().positive().optional(),
});

async function rescheduleBooking(db: Db, rawArgs: unknown) {
  const args = rescheduleBookingRequest.parse(rawArgs);
  const booking = await findBookingForCustomer(db, args);
  const spec = await bookingSlotSpec(db, booking);
  const biz = spec.biz;
  checkMoveAllowed(biz, booking);
  const nowMs = Date.now();
  const dateStr = dateStrOf(brusselsDateOf(args.startsAtMs));
  const today = dateStrOf(brusselsDateOf(nowMs));
  if (args.startsAtMs <= nowMs || dateStr < today || dateStr > addDays(today, HORIZON_DAYS - 1)) {
    throw new Error("Kies een tijdstip in de toekomst, binnen de komende twee weken.");
  }
  const availability = await loadAvailability(db, [biz.id], nowMs);
  const avail = availability.get(biz.id);
  if (!avail) throw new Error("Zaak niet gevonden.");
  // Medewerkerwissel bij het verzetten (batch 7): de nieuwe medewerker
  // moet bij de zaak horen, actief zijn en de dienst kunnen uitvoeren.
  // Een verkeerde of inactieve medewerker geeft een nette fout in
  // plaats van een stille terugval naar de oude medewerker.
  let newStaff: { id: number; name: string } | null = null;
  if (args.staffId !== undefined) {
    const row = await requireStaff(db, biz.id, args.staffId);
    if (!canStaffDoService(spec.staffIds, args.staffId)) {
      throw new Error(`Deze medewerker voert ${spec.label.toLowerCase()} niet uit.`);
    }
    newStaff = { id: row.id, name: row.name };
  }
  const staffData = await loadStaffData(db, [biz.id]);
  const data = bizDataForStaffIds(avail, spec.staffIds, staffData);
  const bookings = avail.bookings.filter((b) => b.id !== booking.id);
  const slot = slotsFor(
    data,
    spec.durationMin,
    dateStr,
    bookings,
    avail.blocked,
    nowMs,
    newStaff ? newStaff.id : booking.staffId ?? undefined,
  ).find((s) => s.startsAtMs === args.startsAtMs);
  if (!slot) throw new Error("Dat tijdstip bestaat niet (meer). Kies een ander moment.");
  if (slot.freeSeats <= 0) throw new Error("Dat tijdstip is niet (meer) vrij. Kies een ander moment.");
  const staff =
    newStaff ?? (booking.staffId !== null
      ? { id: booking.staffId, name: booking.staffName }
      : slot.staffId !== null
        ? { id: slot.staffId, name: slot.staffName ?? "" }
        : null);
  const moved = await moveBooking(db, booking, args.startsAtMs, staff);
  const reviewed = await reviewedBookingIds(db, [moved.id]);
  return { booking: toBookingOut(moved, reviewed.has(moved.id)) };
}

// --- "Vandaag nog vrij" ----------------------------------------------------------

const getTodayFreeRequest = z.object({
  category: categoryId.optional(),
  city: z.string().trim().min(1).max(80).optional(),
});

/** Eerste vrije slot van vandaag per zaak (alle categorieën, of één
 *  categorie; optioneel gefilterd op gemeente). Alleen zaken met een
 *  vrije plek vandaag komen terug, gesorteerd op tijdstip. */
async function getTodayFree(db: Db, rawArgs: unknown) {
  const args = getTodayFreeRequest.parse(rawArgs);
  const nowMs = Date.now();
  const today = dateStrOf(brusselsDateOf(nowMs));
  let bizRows = await db
    .select()
    .from(schema.businesses)
    .where(eq(schema.businesses.status, "actief"));
  if (args.category) bizRows = bizRows.filter((b) => b.category === args.category);
  if (args.city) bizRows = bizRows.filter((b) => b.city === args.city);
  if (bizRows.length === 0) return { today, free: [] };
  await materializeRecurring(db, bizRows.map((b) => b.id), nowMs);
  const services = await activeServices(db, bizRows.map((b) => b.id));
  const availability = await loadAvailability(db, bizRows.map((b) => b.id), nowMs);
  const staffData = await loadStaffData(db, bizRows.map((b) => b.id));
  const free: {
    businessId: number;
    businessName: string;
    businessAddress: string;
    city: string;
    category: string;
    serviceId: number;
    serviceLabel: string;
    durationMin: number;
    priceCents: number | null;
    startsAtMs: number;
    staffId: number | null;
    staffName: string | null;
  }[] = [];
  const promosByBiz = await loadPromotions(db, bizRows.map((b) => b.id));
  for (const biz of bizRows) {
    const avail = availability.get(biz.id);
    if (!avail) continue;
    let best: (typeof free)[number] | null = null;
    for (const svc of services.filter((s) => s.businessId === biz.id)) {
      const data = bizDataForService(avail, svc, staffData);
      const slot = slotsFor(data, svc.durationMin, today, avail.bookings, avail.blocked, nowMs).find(
        (s) => s.freeSeats > 0,
      );
      if (slot && (!best || slot.startsAtMs < best.startsAtMs)) {
        best = {
          businessId: biz.id,
          businessName: biz.name,
          businessAddress: biz.address,
          city: biz.city,
          category: biz.category,
          serviceId: svc.id,
          serviceLabel: svc.label,
          durationMin: svc.durationMin,
          // Prijs na korting als er vandaag een actie geldt op deze dienst.
          priceCents: discountedPriceCents(svc.priceCents, promosByBiz.get(biz.id) ?? [], svc.id, today),
          startsAtMs: slot.startsAtMs,
          staffId: slot.staffId,
          staffName: slot.staffName,
        };
      }
    }
    if (best) free.push(best);
  }
  free.sort((a, b) => a.startsAtMs - b.startsAtMs);
  return { today, free: free.slice(0, 12) };
}

// --- Stille klanten --------------------------------------------------------------

/** Grens voor "stille klanten": geen bevestigde boeking in de afgelopen
 *  6 weken (en geen komende boeking). */
export const QUIET_WEEKS = 6;

/** Pure regel: is deze klant stil? lastConfirmedMs is het laatste
 *  bevestigde boekingstijdstip (0 = nooit bevestigd geboekt),
 *  hasUpcoming is er een komende bevestigde boeking. */
export function isQuietCustomer(
  lastConfirmedMs: number,
  hasUpcoming: boolean,
  nowMs: number,
  quietWeeks: number = QUIET_WEEKS,
): boolean {
  if (lastConfirmedMs <= 0 || hasUpcoming) return false;
  return lastConfirmedMs < nowMs - quietWeeks * 7 * 24 * 3600_000;
}

const listQuietCustomersRequest = z.object({ ...authFields });

/** Klanten zonder bevestigde boeking in de afgelopen 6 weken en zonder
 *  komende boeking, stilste eerst. Alleen een lijst om klanten terug te
 *  winnen — er worden geen berichten verstuurd. */
async function listQuietCustomers(db: Db, rawArgs: unknown) {
  const args = listQuietCustomersRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const nowMs = Date.now();
  const bookingRows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.businessId, biz.id));
  const knownRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.businessId, biz.id));
  const known = new Map(knownRows.map((c) => [c.phone, c]));
  const grouped = new Map<
    string,
    { bookingCount: number; lastConfirmedMs: number; hasUpcoming: boolean; noShowCount: number; lastName: string }
  >();
  for (const b of bookingRows) {
    if (b.status !== "confirmed") continue;
    const phone = normalizePhone(b.customerPhone);
    const g = grouped.get(phone) ?? {
      bookingCount: 0,
      lastConfirmedMs: 0,
      hasUpcoming: false,
      noShowCount: 0,
      lastName: "",
    };
    g.bookingCount += 1;
    g.lastConfirmedMs = Math.max(g.lastConfirmedMs, b.startsAt);
    if (b.startsAt >= nowMs) g.hasUpcoming = true;
    if (b.noShow) g.noShowCount += 1;
    g.lastName = b.customerName;
    grouped.set(phone, g);
  }
  const customers = [...grouped.entries()]
    .filter(([, g]) => isQuietCustomer(g.lastConfirmedMs, g.hasUpcoming, nowMs))
    .map(([phone, g]) => {
      const c = known.get(phone);
      return {
        phone,
        name: c && c.name !== "" ? c.name : g.lastName,
        notes: c?.notes ?? "",
        bookingCount: g.bookingCount,
        lastBookingMs: g.lastConfirmedMs,
        noShowCount: g.noShowCount,
        /** Markering van de zaak: deze klant kwam minstens 2× niet opdagen. */
        flagged: c?.flaggedNoShow ?? false,
      };
    })
    .sort((a, b) => a.lastBookingMs - b.lastBookingMs);
  return { quietWeeks: QUIET_WEEKS, customers };
}

// --- Terugkerende afspraak ---------------------------------------------------------
// Herhalingen worden concreet zodra ze binnen de 14-daagse horizon van
// de engine vallen: een reeks "elke 4 weken" maakt dus geen boekingen
// voor over 3 maanden aan — die ontstaan pas als de datum nadert. De
// aanmaak gebeurt lui, bij elke slotberekening die de zaak raakt
// (finder, chat, zaakpagina, boeken, dashboard, "Mijn boekingen"):
// zo telt een herhaling altijd mee als bezet slot zodra ze bestaat,
// en nooit eerder. Is het slot van een herhaling al bezet, dan wordt
// die herhaling overgeslagen (geen dubbele boeking) en schuift de
// reeks door naar de volgende. Een gestopte reeks maakt geen nieuwe
// boekingen meer aan; al gemaakte boekingen blijven staan.

/** Telt weken op bij een epoch-ms, met behoud van de Brusselse
 *  wandkloktijd (dus ook over een zomer/wintertijdovergang heen). */
export function addWeeksToMs(ms: number, weeks: number): number {
  const d = dateStrOf(brusselsDateOf(ms));
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return brusselsToMs(addDays(d, weeks * 7), get("hour") * 60 + get("minute"));
}

type RecurringRow = typeof schema.recurringBookings.$inferSelect;

/** Maakt herhalingen van actieve reeksen concreet zodra ze binnen de
 *  14-daagse horizon vallen. Gooit nooit: een fout in één reeks mag
 *  een slotberekening niet breken. */
async function materializeRecurring(db: Db, businessIds: number[], nowMs: number): Promise<void> {
  if (businessIds.length === 0) return;
  try {
    const series = await db
      .select()
      .from(schema.recurringBookings)
      .where(
        and(
          inArray(schema.recurringBookings.businessId, businessIds),
          eq(schema.recurringBookings.status, "actief"),
        ),
      );
    if (series.length === 0) return;
    const today = dateStrOf(brusselsDateOf(nowMs));
    const horizonEndMs = brusselsToMs(addDays(today, HORIZON_DAYS - 1), 24 * 60);
    for (const s of series) {
      try {
        await materializeSeries(db, s, nowMs, horizonEndMs);
      } catch {
        // Eén reeks mag de rest niet breken.
        continue;
      }
    }
  } catch {
    return;
  }
}

async function materializeSeries(
  db: Db,
  s: RecurringRow,
  nowMs: number,
  horizonEndMs: number,
): Promise<void> {
  const biz = await requireBusiness(db, s.businessId);
  if (biz.status !== "actief") return;
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, s.serviceId));
  const service = svcRows[0];
  if (!service || service.businessId !== biz.id || !service.active) return;
  const availability = await loadAvailability(db, [biz.id], nowMs);
  const avail = availability.get(biz.id);
  if (!avail) return;
  const staffData = await loadStaffData(db, [biz.id]);
  const data = bizDataForService(avail, service, staffData);
  let next = s.nextStartsAtMs;
  let advanced = false;
  // Maximaal 4 herhalingen per aanroep: binnen 14 dagen zijn dat er bij
  // een wekelijkse reeks hooguit 2, dus dit is ruim.
  for (let i = 0; i < 4 && next <= horizonEndMs; i++) {
    if (next > nowMs) {
      const dateStr = dateStrOf(brusselsDateOf(next));
      const slot = slotsFor(
        data,
        service.durationMin,
        dateStr,
        avail.bookings,
        avail.blocked,
        nowMs,
        s.staffId ?? undefined,
      ).find((x) => x.startsAtMs === next);
      if (slot && slot.freeSeats > 0) {
        const staff =
          s.staffId !== null
            ? { id: s.staffId, name: s.staffName }
            : slot.staffId !== null
              ? { id: slot.staffId, name: slot.staffName ?? "" }
              : null;
        await insertBooking(db, biz, service, next, s.customerName, s.customerPhone, staff, s.id);
      }
      // Vrij of niet: deze herhaling is afgehandeld — schuif door naar
      // de volgende (een bezet slot wordt dus overgeslagen, nooit
      // dubbel geboekt).
    }
    next = addWeeksToMs(next, s.intervalWeeks);
    advanced = true;
  }
  if (advanced && next !== s.nextStartsAtMs) {
    await db
      .update(schema.recurringBookings)
      .set({ nextStartsAtMs: next })
      .where(eq(schema.recurringBookings.id, s.id));
  }
}

const recurringOut = z.object({
  id: z.number(),
  businessId: z.number(),
  businessName: z.string(),
  serviceId: z.number(),
  serviceLabel: z.string(),
  staffId: z.number().nullable(),
  staffName: z.string(),
  intervalWeeks: z.number(),
  firstStartsAtMs: z.number(),
  nextStartsAtMs: z.number(),
  status: z.enum(["actief", "gestopt"]),
  createdBookingCount: z.number(),
  nextBookingMs: z.number().nullable(),
});

async function toRecurringOut(db: Db, row: RecurringRow): Promise<z.infer<typeof recurringOut>> {
  const biz = await requireBusiness(db, row.businessId);
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, row.serviceId));
  const service = svcRows[0];
  const bookings = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.recurringId, row.id));
  const confirmed = bookings.filter((b) => b.status === "confirmed");
  const upcoming = confirmed
    .filter((b) => b.startsAt >= Date.now())
    .sort((a, b) => a.startsAt - b.startsAt);
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: biz.name,
    serviceId: row.serviceId,
    serviceLabel: service?.label ?? "Dienst",
    staffId: row.staffId,
    staffName: row.staffName,
    intervalWeeks: row.intervalWeeks,
    firstStartsAtMs: row.firstStartsAtMs,
    nextStartsAtMs: row.nextStartsAtMs,
    status: row.status,
    createdBookingCount: confirmed.length,
    nextBookingMs: upcoming[0]?.startsAt ?? null,
  };
}

const createRecurringBookingRequest = z.object({
  bookingId: z.number().int().positive().optional(),
  businessId: z.number().int().positive().optional(),
  serviceId: z.number().int().positive().optional(),
  startsAtMs: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(80).optional(),
  phone: z.string().trim().min(6).max(24),
  staffId: z.number().int().positive().optional(),
  intervalWeeks: z.number().int().min(1).max(12),
});

/** Maakt een terugkerende afspraak: dezelfde dienst (en medewerker als
 *  gekozen) om de zoveel weken, tot de klant stopt. Met bookingId wordt
 *  een bestaande boeking het anker van de reeks; zonder bookingId wordt
 *  de ankerboeking nieuw gemaakt (zelfde slotcontrole als bookSlot). */
async function createRecurringBooking(db: Db, rawArgs: unknown) {
  const args = createRecurringBookingRequest.parse(rawArgs);
  const nowMs = Date.now();
  const phone = normalizePhone(args.phone);
  let biz: BusinessRow;
  let service: ServiceRow;
  let anchorMs: number;
  let anchorBookingId: number | null = null;
  let customerName: string;
  let staff: { id: number; name: string } | null = null;

  if (args.bookingId !== undefined) {
    const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, args.bookingId));
    const booking = rows[0];
    if (!booking || booking.customerPhone !== phone) {
      throw new Error("Boeking niet gevonden voor dit telefoonnummer.");
    }
    if (booking.status !== "confirmed") throw new Error("Deze boeking is al geannuleerd.");
    if (booking.recurringId !== null) {
      throw new Error("Deze boeking is al onderdeel van een terugkerende afspraak.");
    }
    ({ biz, service } = await bookingService(db, booking));
    anchorMs = booking.startsAt;
    anchorBookingId = booking.id;
    customerName = booking.customerName;
    if (booking.staffId !== null) staff = { id: booking.staffId, name: booking.staffName };
    if (args.staffId !== undefined && args.staffId !== booking.staffId) {
      throw new Error("De medewerker van de reeks moet dezelfde zijn als die van de boeking.");
    }
  } else {
    if (
      args.businessId === undefined ||
      args.serviceId === undefined ||
      args.startsAtMs === undefined ||
      !args.name
    ) {
      throw new Error("Kies een zaak, dienst en tijdstip om de reeks te starten.");
    }
    biz = await requireBusiness(db, args.businessId);
    if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
    const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
    const svc = svcRows[0];
    if (!svc || svc.businessId !== biz.id || !svc.active) {
      throw new Error("Onbekende dienst bij deze zaak.");
    }
    service = svc;
    customerName = args.name;
    const availability = await loadAvailability(db, [biz.id], nowMs);
    const avail = availability.get(biz.id);
    if (!avail) throw new Error("Zaak niet gevonden.");
    const staffData = await loadStaffData(db, [biz.id]);
    if (args.staffId !== undefined) {
      const member = await requireStaff(db, biz.id, args.staffId);
      const linkedIds = staffData.serviceStaffIds.get(svc.id) ?? [];
      if (linkedIds.length > 0 && !linkedIds.includes(args.staffId)) {
        throw new Error("Deze medewerker voert deze dienst niet uit.");
      }
      staff = { id: member.id, name: member.name };
    }
    const data = bizDataForService(avail, svc, staffData);
    const dateStr = dateStrOf(brusselsDateOf(args.startsAtMs));
    const slot = slotsFor(
      data,
      svc.durationMin,
      dateStr,
      avail.bookings,
      avail.blocked,
      nowMs,
      args.staffId,
    ).find((s) => s.startsAtMs === args.startsAtMs);
    if (!slot) throw new Error("Dat tijdstip bestaat niet (meer). Kies een ander moment.");
    if (slot.freeSeats <= 0) throw new Error("Dat tijdstip is net volzet. Kies een ander moment.");
    if (!staff && slot.staffId !== null) staff = { id: slot.staffId, name: slot.staffName ?? "" };
    anchorMs = args.startsAtMs;
  }

  const nextMs = addWeeksToMs(anchorMs, args.intervalWeeks);
  const inserted = await db
    .insert(schema.recurringBookings)
    .values({
      businessId: biz.id,
      serviceId: service.id,
      customerName,
      customerPhone: phone,
      staffId: staff?.id ?? null,
      staffName: staff?.name ?? "",
      intervalWeeks: args.intervalWeeks,
      firstStartsAtMs: anchorMs,
      nextStartsAtMs: nextMs,
      status: "actief",
    })
    .returning();
  const series = inserted[0];
  if (!series) throw new Error("Terugkerende afspraak aanmaken is niet gelukt. Probeer het opnieuw.");
  if (anchorBookingId !== null) {
    await db
      .update(schema.bookings)
      .set({ recurringId: series.id })
      .where(eq(schema.bookings.id, anchorBookingId));
  } else {
    const booking = await insertBooking(db, biz, service, anchorMs, customerName, phone, staff, series.id);
    anchorBookingId = booking.id;
  }
  // Herhalingen die nu al binnen de horizon vallen meteen concreet maken.
  await materializeRecurring(db, [biz.id], nowMs);
  return { recurring: await toRecurringOut(db, series), bookingId: anchorBookingId };
}

const listRecurringBookingsRequest = z.object({ phone: z.string().trim().min(6).max(24) });

async function listRecurringBookings(db: Db, rawArgs: unknown) {
  const args = listRecurringBookingsRequest.parse(rawArgs);
  const phone = normalizePhone(args.phone);
  const nowMs = Date.now();
  const rows = await db
    .select()
    .from(schema.recurringBookings)
    .where(eq(schema.recurringBookings.customerPhone, phone))
    .orderBy(desc(schema.recurringBookings.createdAt));
  // Herhalingen die intussen binnen de horizon vallen concreet maken,
  // zodat de klant ze meteen bij "Mijn boekingen" ziet.
  const businessIds = [...new Set(rows.filter((r) => r.status === "actief").map((r) => r.businessId))];
  await materializeRecurring(db, businessIds, nowMs);
  const recurring: z.infer<typeof recurringOut>[] = [];
  for (const row of rows) recurring.push(await toRecurringOut(db, row));
  return { recurring };
}

const stopRecurringBookingRequest = z.object({
  recurringId: z.number().int().positive(),
  phone: z.string().trim().min(6).max(24),
});

/** Stopt een reeks: er worden geen nieuwe herhalingen meer aangemaakt.
 *  Al gemaakte boekingen blijven staan; die annuleert de klant apart. */
async function stopRecurringBooking(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = stopRecurringBookingRequest.parse(rawArgs);
  const phone = normalizePhone(args.phone);
  const rows = await db
    .select()
    .from(schema.recurringBookings)
    .where(eq(schema.recurringBookings.id, args.recurringId));
  const row = rows[0];
  if (!row || row.customerPhone !== phone) {
    throw new Error("Terugkerende afspraak niet gevonden voor dit telefoonnummer.");
  }
  if (row.status === "gestopt") throw new Error("Deze reeks is al gestopt.");
  await db
    .update(schema.recurringBookings)
    .set({ status: "gestopt" })
    .where(eq(schema.recurringBookings.id, row.id));
  return { ok: true as const };
}

// --- Wachtlijst -------------------------------------------------------------------

const waitlistOut = z.object({
  id: z.number(),
  businessId: z.number(),
  serviceId: z.number(),
  serviceLabel: z.string(),
  date: z.string().nullable(),
  afterMin: z.number().nullable(),
  beforeMin: z.number().nullable(),
  customerName: z.string(),
  customerPhone: z.string(),
  createdAtMs: z.number(),
  /** Eerste vrije slot dat past bij dit wachtlijst-item (ms), of null als
   *  er nu geen plek vrij is. */
  freeSlotMs: z.number().nullable(),
});

type WaitlistRow = typeof schema.waitlist.$inferSelect;

function toWaitlistOut(row: WaitlistRow, serviceLabel: string, freeSlotMs: number | null): z.infer<typeof waitlistOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    serviceId: row.serviceId,
    serviceLabel,
    date: row.date,
    afterMin: row.afterMin,
    beforeMin: row.beforeMin,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    createdAtMs: row.createdAt,
    freeSlotMs,
  };
}

/** Eerste vrije slot dat past bij een wachtlijst-item (dienst + datum +
 *  tijdvenster), of null. */
async function waitlistFreeSlotMs(db: Db, row: WaitlistRow, nowMs: number): Promise<number | null> {
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, row.serviceId));
  const svc = svcRows[0];
  if (!svc || svc.businessId !== row.businessId || !svc.active) return null;
  const availability = await loadAvailability(db, [row.businessId], nowMs);
  const avail = availability.get(row.businessId);
  if (!avail) return null;
  const staffData = await loadStaffData(db, [row.businessId]);
  const data = bizDataForService(avail, svc, staffData);
  const slot = firstFreeSlot(
    data,
    svc.durationMin,
    avail.bookings,
    avail.blocked,
    nowMs,
    row.date ?? undefined,
    undefined,
    { afterMin: row.afterMin, beforeMin: row.beforeMin },
  );
  return slot?.startsAtMs ?? null;
}

const addWaitlistEntryRequest = z.object({
  businessId: z.number().int().positive(),
  serviceId: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  afterMin: z.number().int().min(0).max(1439).optional(),
  beforeMin: z.number().int().min(0).max(1439).optional(),
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(6).max(24),
});

async function addWaitlistEntry(db: Db, rawArgs: unknown) {
  const args = addWaitlistEntryRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
  const svc = svcRows[0];
  if (!svc || svc.businessId !== biz.id || !svc.active) throw new Error("Onbekende dienst bij deze zaak.");
  if (args.afterMin !== undefined && args.beforeMin !== undefined && args.beforeMin <= args.afterMin) {
    throw new Error("Het einde van het tijdvenster moet na het begin liggen.");
  }
  if (args.date !== undefined) {
    const today = dateStrOf(brusselsDateOf(Date.now()));
    if (args.date < today || args.date > addDays(today, HORIZON_DAYS - 1)) {
      throw new Error("Kies een datum binnen de komende twee weken.");
    }
  }
  const inserted = await db
    .insert(schema.waitlist)
    .values({
      businessId: biz.id,
      serviceId: svc.id,
      date: args.date ?? null,
      afterMin: args.afterMin ?? null,
      beforeMin: args.beforeMin ?? null,
      customerName: args.name,
      customerPhone: normalizePhone(args.phone),
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Op de wachtlijst zetten is niet gelukt. Probeer het opnieuw.");
  const freeSlotMs = await waitlistFreeSlotMs(db, row, Date.now());
  return { entry: toWaitlistOut(row, svc.label, freeSlotMs) };
}

const listWaitlistRequest = z.object({ ...authFields });

async function listWaitlist(db: Db, rawArgs: unknown) {
  const args = listWaitlistRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db
    .select()
    .from(schema.waitlist)
    .where(eq(schema.waitlist.businessId, biz.id))
    .orderBy(asc(schema.waitlist.createdAt));
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.businessId, biz.id));
  const labelById = new Map(svcRows.map((s) => [s.id, s.label]));
  const nowMs = Date.now();
  const entries: z.infer<typeof waitlistOut>[] = [];
  for (const row of rows) {
    const freeSlotMs = await waitlistFreeSlotMs(db, row, nowMs);
    entries.push(toWaitlistOut(row, labelById.get(row.serviceId) ?? "Dienst", freeSlotMs));
  }
  return { entries };
}

const removeWaitlistEntryRequest = z.object({ ...authFields, waitlistId: z.number().int().positive() });

async function removeWaitlistEntry(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeWaitlistEntryRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.waitlist).where(eq(schema.waitlist.id, args.waitlistId));
  const row = rows[0];
  if (!row || row.businessId !== biz.id) throw new Error("Wachtlijst-item niet gevonden.");
  await db.delete(schema.waitlist).where(eq(schema.waitlist.id, row.id));
  return { ok: true as const };
}

const addReviewRequest = z.object({
  referenceCode: z.string().trim().min(1).max(20),
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().max(500).optional(),
});

async function addReview(db: Db, rawArgs: unknown) {
  const args = addReviewRequest.parse(rawArgs);
  const rows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.referenceCode, args.referenceCode.toUpperCase()));
  const row = rows[0];
  if (!row) throw new Error("Boeking niet gevonden met deze referentiecode.");
  if (row.status !== "confirmed") throw new Error("Alleen een bevestigde boeking kan beoordeeld worden.");
  if (row.startsAt + row.durationMin * 60_000 > Date.now()) {
    throw new Error("Je kan pas een beoordeling achterlaten nadat de afspraak heeft plaatsgevonden.");
  }
  const existing = await db.select().from(schema.reviews).where(eq(schema.reviews.bookingId, row.id));
  if (existing.length > 0) throw new Error("Je hebt deze boeking al beoordeeld.");
  const inserted = await db
    .insert(schema.reviews)
    .values({
      businessId: row.businessId,
      bookingId: row.id,
      rating: args.rating,
      text: args.text ?? "",
      customerName: row.customerName,
    })
    .returning();
  const review = inserted[0];
  if (!review) throw new Error("Beoordeling opslaan is niet gelukt. Probeer het opnieuw.");
  return { review: toReviewOut(review) };
}

const listReviewsRequest = z.object({ businessId: z.number().int().positive() });

async function listReviews(db: Db, rawArgs: unknown) {
  const args = listReviewsRequest.parse(rawArgs);
  await requireBusiness(db, args.businessId);
  const reviewRows = await db
    .select()
    .from(schema.reviews)
    .where(eq(schema.reviews.businessId, args.businessId))
    .orderBy(desc(schema.reviews.createdAt))
    .limit(50);
  const stats = await reviewStats(db, [args.businessId]);
  const stat = stats.get(args.businessId) ?? { ratingAvg: null, reviewCount: 0 };
  const replyRows =
    reviewRows.length > 0
      ? await db
          .select()
          .from(schema.reviewReplies)
          .where(inArray(schema.reviewReplies.reviewId, reviewRows.map((r) => r.id)))
      : [];
  const replyByReview = new Map(replyRows.map((r) => [r.reviewId, r]));
  return {
    reviews: reviewRows.map((r) => {
      const reply = replyByReview.get(r.id);
      return {
        id: r.id,
        rating: r.rating,
        text: r.text,
        customerName: r.customerName,
        createdAtMs: r.createdAt,
        reply: reply ? { text: reply.text, createdAtMs: reply.createdAt } : null,
      };
    }),
    ratingAvg: stat.ratingAvg,
    reviewCount: stat.reviewCount,
  };
}

// --- Chat: medewerkers, prijs/openingsuren, alternatieven -------------------

/** Lost een medewerkersnaam ("emma") op naar een medewerker van een actieve
 *  zaak in de categorie. Bij meerdere met dezelfde voornaam wint er een
 *  die de gevraagde dienst doet. names zijn alle voornamen (voor de vraag
 *  "Bij wie wil je terecht?"). Met hint null wordt alleen de namenlijst
 *  teruggegeven. */
/** Voornamen van alle actieve medewerkers (zoals in de database),
 *  voor de medewerkersherkenning in de chat: een hint in kleine
 *  letters ("bij emma") telt alleen als het een bekende voornaam is.
 *  Bij een databasefout geeft aiChat een lege lijst door, zodat de
 *  herkenning terugvalt op de hoofdletterregel. */
export async function listActiveStaffFirstNames(db: Db): Promise<string[]> {
  const rows = await db
    .select({ name: schema.staff.name })
    .from(schema.staff)
    .where(eq(schema.staff.active, true));
  const names = new Set<string>();
  for (const r of rows) {
    const first = r.name.split(" ")[0];
    if (first) names.add(first);
  }
  return [...names];
}

async function resolveStaff(
  db: Db,
  category: CategoryId,
  templateId: string | null,
  hint: string | null,
): Promise<{ staff: StaffRow | null; names: string[] }> {
  const bizRows = await db
    .select()
    .from(schema.businesses)
    .where(and(eq(schema.businesses.category, category), eq(schema.businesses.status, "actief")));
  if (bizRows.length === 0) return { staff: null, names: [] };
  const staffData = await loadStaffData(db, bizRows.map((b) => b.id));
  const all = bizRows.flatMap((b) => (staffData.staffByBusiness.get(b.id) ?? []).filter((s) => s.active));
  const names = [...new Set(all.map((s) => s.name.split(" ")[0]!))];
  if (hint === null) return { staff: null, names };
  const matches = all.filter((s) => normalizeText(s.name.split(" ")[0]!) === hint);
  if (matches.length === 0) return { staff: null, names };
  if (matches.length === 1) return { staff: matches[0]!, names };
  if (templateId) {
    const services = await activeServices(db, bizRows.map((b) => b.id));
    const svcIds = services.filter((s) => s.templateId === templateId).map((s) => s.id);
    const linked = matches.filter((m) =>
      svcIds.some((id) => (staffData.serviceStaffIds.get(id) ?? []).includes(m.id)),
    );
    if (linked.length > 0) return { staff: linked[0]!, names };
  }
  return { staff: matches[0]!, names };
}

/** True als de medewerker de gevraagde dienst uitvoert bij een actieve
 *  zaak in de categorie. */
async function isStaffLinkedToTemplate(
  db: Db,
  category: CategoryId,
  templateId: string,
  staffId: number,
): Promise<boolean> {
  const bizRows = await db
    .select()
    .from(schema.businesses)
    .where(and(eq(schema.businesses.category, category), eq(schema.businesses.status, "actief")));
  if (bizRows.length === 0) return false;
  const services = (await activeServices(db, bizRows.map((b) => b.id))).filter(
    (s) => s.templateId === templateId,
  );
  if (services.length === 0) return false;
  const staffData = await loadStaffData(db, bizRows.map((b) => b.id));
  return services.some((s) => (staffData.serviceStaffIds.get(s.id) ?? []).includes(staffId));
}

function euroLabel(cents: number): string {
  return `€${(cents / 100).toFixed(2).replace(".", ",")}`;
}

/** Compacte openingsuren, bv. "ma–vr 09:00–18:00, za 09:00–17:00,
 *  zo gesloten". Dagen met dezelfde uren worden samengevoegd. */
export function formatHoursSummary(
  hours: {
    weekday: number;
    openMin: number;
    closeMin: number;
    breakStartMin: number | null;
    breakEndMin: number | null;
  }[],
): string {
  const dayAbbr = ["zo", "ma", "di", "wo", "do", "vr", "za"];
  const order = [1, 2, 3, 4, 5, 6, 0]; // ma..zo
  const byDay = new Map<number, string>();
  for (const wd of order) {
    const rows = hours.filter((h) => h.weekday === wd);
    if (rows.length === 0) {
      byDay.set(wd, "gesloten");
      continue;
    }
    byDay.set(
      wd,
      rows
        .map((h) => {
          const br =
            h.breakStartMin != null && h.breakEndMin != null
              ? ` (pauze ${hmOf(h.breakStartMin)}–${hmOf(h.breakEndMin)})`
              : "";
          return `${hmOf(h.openMin)}–${hmOf(h.closeMin)}${br}`;
        })
        .join(", "),
    );
  }
  const groups: { idxs: number[]; text: string }[] = [];
  order.forEach((wd, i) => {
    const text = byDay.get(wd)!;
    const last = groups[groups.length - 1];
    if (last && last.text === text && last.idxs[last.idxs.length - 1] === i - 1) last.idxs.push(i);
    else groups.push({ idxs: [i], text });
  });
  return groups
    .map((g) => {
      const days = g.idxs.map((i) => dayAbbr[order[i]!]!);
      const dayText = days.length === 1 ? days[0]! : `${days[0]}–${days[days.length - 1]}`;
      return `${dayText} ${g.text}`;
    })
    .join(", ");
}

/** Dagdeel voor in een zin, bv. "Morgen" of "Volgende week". Lege string
 *  als er geen dag vaststaat. */
function whenTextForTiming(timing: TimingPref | null, dateList: string[] | null, nowMs: number): string {
  const today = dateStrOf(brusselsDateOf(nowMs));
  if (timing === "today") return "Vandaag";
  if (timing === "tomorrow") return "Morgen";
  if (timing === "day_after_tomorrow") return "Overmorgen";
  if (timing === "next_week") return "Volgende week";
  if (timing === "weekend") return "Dit weekend";
  if (dateList && dateList.length === 1) {
    const d = dateList[0]!;
    if (d === today) return "Vandaag";
    if (d === addDays(today, 1)) return "Morgen";
    if (d === addDays(today, 2)) return "Overmorgen";
    return nlDateLabel(d);
  }
  return "";
}

/** Beantwoordt een prijs- of openingsvraag. Geeft null als de vraag niet
 *  te beantwoorden is zonder meer context: de chat vraagt dan verder met
 *  templateQuestion. Keuze bij prijzen: de chat geeft het bereik over de
 *  passende zaken (prijzen verschillen per zaak), niet één willekeurige
 *  prijs. */
async function answerInfoQuestion(
  db: Db,
  state: AiState,
  intent: "price" | "hours",
): Promise<{ message: string; quickReplies: string[] } | null> {
  if (!state.category) return null;
  const bizRows = await db
    .select()
    .from(schema.businesses)
    .where(and(eq(schema.businesses.category, state.category), eq(schema.businesses.status, "actief")));
  if (bizRows.length === 0) return null;
  if (intent === "price") {
    if (!state.templateId) return null;
    const template = getTemplate(state.category, state.templateId);
    if (!template) return null;
    const services = (await activeServices(db, bizRows.map((b) => b.id))).filter(
      (s) => s.templateId === state.templateId,
    );
    const prices = [...new Set(services.map((s) => s.priceCents).filter((p): p is number => p !== null))].sort(
      (a, b) => a - b,
    );
    if (prices.length === 0) {
      return {
        message: `De prijs van ${template.label.toLowerCase()} hangt af van de zaak. Kies een zaak in de zoeker bovenaan om de exacte prijs te zien.`,
        quickReplies: quickRepliesFor(state),
      };
    }
    const priceText =
      prices.length === 1
        ? euroLabel(prices[0]!)
        : `${euroLabel(prices[0]!)} tot ${euroLabel(prices[prices.length - 1]!)}`;
    return {
      message: `${template.label} kost ${priceText}${prices.length > 1 ? ", afhankelijk van de zaak" : ""}. Wil je een afspraak boeken?`,
      quickReplies: quickRepliesFor(state),
    };
  }
  // Openingsuren: per zaak één compacte regel, maximaal 5 zaken.
  const hourRows = await db
    .select()
    .from(schema.openingHours)
    .where(inArray(schema.openingHours.businessId, bizRows.map((b) => b.id)));
  const shown = bizRows.slice(0, 5);
  const lines = shown.map((b) => {
    const hours = hourRows.filter((h) => h.businessId === b.id);
    return `${b.name} (${b.city}): ${formatHoursSummary(hours)}.`;
  });
  if (bizRows.length > 5) {
    const plural =
      state.category === "kapper" ? "kappers" : state.category === "restaurant" ? "restaurants" : "salons";
    lines.push(`… en nog ${bizRows.length - 5} andere ${plural}.`);
  }
  return { message: lines.join(" "), quickReplies: quickRepliesFor(state) };
}

/** Eerstvolgende vrije slot ná het gevraagde venster, als dat venster vol
 *  is. Alleen zinvol bij een gesloten venster (beforeMin): een open venster
 *  ("na 16 uur") zoekt al tot het einde van de horizon. Zoekt eerst op
 *  dezelfde dag(en), daarna in de hele horizon. */
async function findAlternative(
  db: Db,
  state: AiState,
  effectiveTiming: TimingPref | null,
  nowMs: number,
): Promise<{ alt: NonNullable<AiState["pendingAlternative"]>; windowText: string } | null> {
  if (state.category === null || state.templateId === null || state.beforeMin == null) return null;
  const template = getTemplate(state.category, state.templateId);
  if (!template) return null;
  const dateList = state.onlyDate ? [state.onlyDate] : datesForTiming(effectiveTiming, nowMs);
  const altWindow: TimeWindow = { afterMin: state.beforeMin, beforeMin: null };
  const staffId = state.staffId ?? undefined;
  const toAlt = async (best: Candidate): Promise<NonNullable<AiState["pendingAlternative"]>> => {
    const promos = await loadPromotions(db, [best.avail.biz.id]);
    return {
      businessId: best.avail.biz.id,
      businessName: best.avail.biz.name,
      businessAddress: best.avail.biz.address,
      serviceId: best.service.id,
      serviceLabel: best.service.label,
      durationMin: best.service.durationMin,
      // Prijs na korting op de dag van het alternatieve slot.
      priceCents: discountedPriceCents(
        best.service.priceCents,
        promos.get(best.avail.biz.id) ?? [],
        best.service.id,
        dateStrOf(brusselsDateOf(best.slotMs)),
      ),
      startsAtMs: best.slotMs,
      staffId: best.staffId,
      staffName: best.staffName,
      partySize: state.partySize,
      bookedFor: state.bookedFor,
    };
  };
  const dayPart = whenTextForTiming(effectiveTiming, dateList, nowMs);
  const windowPart =
    state.afterMin != null
      ? `tussen ${hmOf(state.afterMin)} en ${hmOf(state.beforeMin)}`
      : `vóór ${hmOf(state.beforeMin)}`;
  const windowText = `${dayPart ? `${dayPart} ` : ""}${windowPart}`;
  if (dateList) {
    const best = await findEarliestCandidate(db, state.category, state.templateId, nowMs, dateList, staffId, altWindow);
    if (best) return { alt: await toAlt(best), windowText };
  }
  const best = await findEarliestCandidate(db, state.category, state.templateId, nowMs, undefined, staffId, altWindow);
  if (best) return { alt: await toAlt(best), windowText };
  return null;
}

const aiChatRequest = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(600),
      }),
    )
    .min(1)
    .max(40),
  state: z
    .object({
      category: categoryId.nullable().optional(),
      templateId: z.string().max(40).nullable().optional(),
      timing: timingPref.nullable().optional(),
      onlyDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      name: z.string().max(80).nullable().optional(),
      afterMin: z.number().int().min(0).max(1439).nullable().optional(),
      beforeMin: z.number().int().min(0).max(1439).nullable().optional(),
      manage: z.enum(["cancel", "reschedule"]).nullable().optional(),
      lookupBookings: z.boolean().optional(),
      refCode: z.string().max(20).nullable().optional(),
      managePhone: z.string().max(24).nullable().optional(),
      manageTarget: z
        .object({
          onlyDateStr: z.string().nullable(),
          dateList: z.array(z.string()).nullable(),
          afterMin: z.number().int().min(0).max(1439).nullable(),
          beforeMin: z.number().int().min(0).max(1439).nullable(),
        })
        .nullable()
        .optional(),
      pendingReschedule: z
        .object({
          bookingId: z.number().int().positive(),
          startsAtMs: z.number().int().positive(),
          businessName: z.string(),
          serviceLabel: z.string(),
          /** Nieuwe medewerker bij het verzet (batch 7); null = dezelfde. */
          staffId: z.number().int().positive().nullable().optional(),
          staffName: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
      /** Medewerkerwissel bij het verzetten (batch 7). */
      manageStaffId: z.number().int().positive().nullable().optional(),
      manageStaffName: z.string().max(80).nullable().optional(),
      staffNameHint: z.string().max(40).nullable().optional(),
      staffId: z.number().int().positive().nullable().optional(),
      partySize: z.number().int().min(1).max(50).nullable().optional(),
      awaitingStaff: z.boolean().optional(),
      /** Wens van de klant bij de boeking ("graag geen föhn", …). */
      wish: z.string().max(200).nullable().optional(),
      /** Naam van de persoon voor wie de boeking is (batch 6). */
      bookedFor: z.string().max(80).nullable().optional(),
      pendingAlternative: z
        .object({
          businessId: z.number().int().positive(),
          businessName: z.string(),
          businessAddress: z.string(),
          serviceId: z.number().int().positive(),
          serviceLabel: z.string(),
          durationMin: z.number().int().positive(),
          priceCents: z.number().int().nullable(),
          startsAtMs: z.number().int().positive(),
          staffId: z.number().int().positive().nullable(),
          staffName: z.string().nullable(),
          partySize: z.number().int().min(1).max(50).nullable(),
          bookedFor: z.string().max(80).nullable(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
  /** Vaste voorkeuren van de klant (batch 7, uit localStorage): worden
   *  alleen als standaardkeuze ingevuld, nooit opgedrongen. */
  preferences: z
    .object({
      category: categoryId.nullable().optional(),
      templateId: z.string().max(40).nullable().optional(),
      staffNameHint: z.string().max(40).nullable().optional(),
    })
    .nullable()
    .optional(),
});

async function aiChat(db: Db, rawArgs: unknown) {
  const args = aiChatRequest.parse(rawArgs);
  let state: AiState = {
    category: args.state?.category ?? null,
    templateId: args.state?.templateId ?? null,
    timing: args.state?.timing ?? null,
    onlyDate: args.state?.onlyDate ?? null,
    name: args.state?.name ?? null,
    afterMin: args.state?.afterMin ?? null,
    beforeMin: args.state?.beforeMin ?? null,
    manage: args.state?.manage ?? null,
    lookupBookings: args.state?.lookupBookings ?? false,
    refCode: args.state?.refCode ?? null,
    managePhone: args.state?.managePhone ?? null,
    manageTarget: args.state?.manageTarget ?? null,
    pendingReschedule: args.state?.pendingReschedule
      ? {
          ...args.state.pendingReschedule,
          staffId: args.state.pendingReschedule.staffId ?? null,
          staffName: args.state.pendingReschedule.staffName ?? null,
        }
      : null,
    manageStaffId: args.state?.manageStaffId ?? null,
    manageStaffName: args.state?.manageStaffName ?? null,
    staffNameHint: args.state?.staffNameHint ?? null,
    staffId: args.state?.staffId ?? null,
    partySize: args.state?.partySize ?? null,
    awaitingStaff: args.state?.awaitingStaff ?? false,
    wish: args.state?.wish ?? null,
    bookedFor: args.state?.bookedFor ?? null,
    pendingAlternative: args.state?.pendingAlternative ?? null,
  };
  // Bekende medewerkersvoornamen voor de herkenning: een hint in kleine
  // letters ("bij emma") telt alleen als het een bekende voornaam is;
  // een gewoon woord ("met iets") wordt nooit een medewerker.
  let knownStaffNames: string[] = [];
  try {
    knownStaffNames = await listActiveStaffFirstNames(db);
  } catch {
    knownStaffNames = [];
  }
  // Deterministische extractie (geen LLM in de standalone-versie).
  state = keywordExtract(args.messages, state, knownStaffNames);

  const lastUser = [...args.messages].reverse().find((m) => m.role === "user");
  if (lastUser) state = applyExactMatch(state, lastUser.content);

  // LLM-intentie (Groq) als de sleutel gezet is. Bij elke fout valt de
  // extractie stil terug op de regels hierboven; zonder sleutel
  // verandert er niets.
  let llmIntent: LlmIntent | null = null;
  try {
    llmIntent = await extractIntentWithLlm(db, args.messages);
  } catch {
    llmIntent = null;
  }
  if (llmIntent) state = applyLlmIntent(state, llmIntent, Date.now(), knownStaffNames);

  // Vaste voorkeuren van de klant (batch 7): alleen als standaardkeuze
  // invullen voor wat de klant nog niet zelf noemde.
  state = applyCustomerPreferences(state, args.preferences ?? null);

  if (state.templateId) {
    if (state.category) {
      if (!getTemplate(state.category, state.templateId)) state.templateId = null;
    } else {
      for (const cat of CATEGORIES) {
        if (cat.templates.some((t) => t.id === state.templateId)) {
          state.category = cat.id;
          break;
        }
      }
    }
  }

  // Beheer-intent ("annuleer mijn boeking", "verzet mijn afspraak naar
  // morgen 16 uur") uit het laatste bericht. Een nieuwe intent wist een
  // eventueel lopend beheer-verzoek. Identificatie (referentiecode of
  // telefoonnummer) wordt uit hetzelfde bericht gehaald.
  if (lastUser) {
    const intent = detectManageIntent(lastUser.content);
    if (intent && intent !== state.manage) {
      state = {
        ...state,
        manage: intent,
        pendingReschedule: null,
        pendingAlternative: null,
        manageTarget: null,
        manageStaffId: null,
        manageStaffName: null,
        timing: null,
        afterMin: null,
        beforeMin: null,
      };
    }
    if (state.manage) {
      const code = extractRefCode(lastUser.content);
      if (code) state = { ...state, refCode: code };
      const phone = extractPhone(lastUser.content);
      if (phone) state = { ...state, managePhone: phone };
    }
    // Opzoekvraag ("wat heb ik geboekt?"): een nieuw verzoek — een
    // lopend beheer-verzoek wordt gewist, zoals bij een nieuwe
    // beheer-intent. Identificatie uit hetzelfde bericht wordt bewaard.
    if (detectLookupIntent(lastUser.content) && !state.lookupBookings) {
      state = {
        ...state,
        lookupBookings: true,
        manage: null,
        pendingReschedule: null,
        pendingAlternative: null,
      };
    }
    if (state.lookupBookings) {
      const code = extractRefCode(lastUser.content);
      if (code) state = { ...state, refCode: code };
      const phone = extractPhone(lastUser.content);
      if (phone) state = { ...state, managePhone: phone };
    }
  }

  let proposal: {
    businessId: number;
    businessName: string;
    businessAddress: string;
    serviceId: number;
    startsAtMs: number;
    serviceLabel: string;
    durationMin: number;
    priceCents: number | null;
    staffId: number | null;
    staffName: string | null;
    /** Aantal personen dat meegaat in de boeking (restaurants). */
    partySize: number | null;
    /** Naam van de persoon voor wie de boeking is (batch 6). */
    bookedFor: string | null;
  } | null = null;
  let noAvailability = false;
  let assistantMessage = "";
  let manageQuickReplies: string[] = [];
  let quickRepliesOverride: string[] | null = null;

  // Beheer van een bestaande boeking gaat vóór het boeken van een nieuwe:
  // "annuleer mijn boeking" mag nooit een nieuw voorstel opleveren.
  if (state.manage && lastUser) {
    const handled = await handleManageChat(db, state, lastUser.content);
    assistantMessage = handled.message;
    manageQuickReplies = handled.quickReplies;
    state = handled.state;
  }

  // Opzoeken van boekingen ("wat heb ik geboekt?") gaat vóór het boeken
  // van een nieuwe afspraak, maar ná beheer. Zonder identificatie wordt
  // ernaar gevraagd; met een telefoonnummer worden alle komende
  // boekingen getoond, met een code één boeking. Daarna kan de klant
  // meteen verzetten of annuleren (de identificatie blijft bewaard).
  if (state.lookupBookings && lastUser && !assistantMessage) {
    const nowMs = Date.now();
    let list: BookingRow[] = [];
    if (state.refCode) {
      const rows = await db
        .select()
        .from(schema.bookings)
        .where(eq(schema.bookings.referenceCode, state.refCode));
      const row = rows[0];
      if (!row) {
        assistantMessage = `Ik vind geen boeking met referentiecode ${state.refCode}. Controleer de code in je bevestiging, of geef het telefoonnummer waarmee je boekte.`;
        state = { ...state, refCode: null };
      } else if (row.status !== "confirmed") {
        assistantMessage = "Deze boeking is al geannuleerd.";
        state = freshAiState;
      } else {
        list = [row];
      }
    } else if (state.managePhone) {
      const rows = await db
        .select()
        .from(schema.bookings)
        .where(eq(schema.bookings.customerPhone, state.managePhone))
        .orderBy(asc(schema.bookings.startsAt));
      list = rows.filter((r) => r.status === "confirmed" && r.startsAt >= nowMs);
      if (list.length === 0) {
        assistantMessage =
          "Ik vind geen komende boeking op dit telefoonnummer. Controleer het nummer, of geef je referentiecode.";
        state = { ...state, managePhone: null };
      }
    } else {
      assistantMessage =
        "Wat is het telefoonnummer waarmee je boekte? Of geef je referentiecode uit de bevestiging.";
      quickRepliesOverride = [];
    }
    if (!assistantMessage) {
      const lines = list.map((b, i) =>
        formatLookupBookingLine(list.length === 1 ? null : i + 1, {
          startsAtMs: b.startsAt,
          serviceLabel: b.serviceLabel,
          businessName: b.businessName,
          staffName: b.staffName,
          referenceCode: b.referenceCode,
        }),
      );
      assistantMessage =
        list.length === 1
          ? `Je boeking: ${lines[0]} Wil je iets verzetten of annuleren?`
          : `Je hebt ${list.length} komende afspraken. ${lines.join(" ")} Wil je iets verzetten of annuleren?`;
      quickRepliesOverride = ["Verzet een afspraak", "Annuleer een afspraak"];
      // Opzoeking is klaar; de identificatie (code/telefoon) blijft
      // bewaard zodat "verzet die afspraak" meteen door kan naar beheer.
      state = { ...freshAiState, refCode: state.refCode, managePhone: state.managePhone };
    }
  }

  // Medewerkersvoorkeur oplossen ("bij Emma") vóór de slotzoektocht.
  if (!state.manage && !assistantMessage && state.category && !state.staffId) {
    if (state.staffNameHint) {
      const { staff, names } = await resolveStaff(db, state.category, state.templateId, state.staffNameHint);
      if (staff) {
        state = { ...state, staffId: staff.id, awaitingStaff: false };
      } else {
        const hintName = state.staffNameHint.charAt(0).toUpperCase() + state.staffNameHint.slice(1);
        assistantMessage =
          names.length > 0
            ? `Ik ken geen medewerker met de naam "${hintName}". Bij wie wil je terecht?`
            : `Ik ken geen medewerker met de naam "${hintName}".`;
        quickRepliesOverride = names.slice(0, 6);
        state = { ...state, staffNameHint: null, awaitingStaff: true };
      }
    } else if (state.awaitingStaff) {
      const { names } = await resolveStaff(db, state.category, state.templateId, null);
      assistantMessage = "Bij wie wil je terecht?";
      quickRepliesOverride = names.slice(0, 6);
    }
  }

  // Prijs- of openingsvraag: beantwoorden in plaats van een voorstel te
  // zoeken. Een beheer-verzoek gaat vóór (zie hierboven).
  if (!state.manage && !assistantMessage && lastUser) {
    const infoIntent =
      llmIntent?.intent === "info_price"
        ? "price"
        : llmIntent?.intent === "info_hours"
          ? "hours"
          : detectInfoIntent(lastUser.content);
    if (infoIntent) {
      const answered = await answerInfoQuestion(db, state, infoIntent);
      if (answered) {
        assistantMessage = answered.message;
        quickRepliesOverride = answered.quickReplies;
      }
    }
  }

  // Wens-bevestiging: als de klant een wens meegaf ("graag geen föhn"),
  // bevestig bij het voorstel dat die bij de boeking genoteerd wordt.
  const wishAck = state.wish ? ` Ik noteer je wens ("${state.wish}") bij de boeking.` : "";

  // Bevestiging van een voorgesteld alternatief ("ja" / "nee"). Een ander
  // antwoord wist het voorstel en valt door naar een nieuwe zoektocht.
  if (!state.manage && !assistantMessage && state.pendingAlternative && lastUser) {
    const alt = state.pendingAlternative;
    const nowMs = Date.now();
    if (isAffirmative(lastUser.content)) {
      const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, alt.serviceId));
      const svc = svcRows[0];
      const availability = await loadAvailability(db, [alt.businessId], nowMs);
      const avail = availability.get(alt.businessId);
      const staffData = await loadStaffData(db, [alt.businessId]);
      const dateStr = dateStrOf(brusselsDateOf(alt.startsAtMs));
      const slot =
        avail && svc
          ? slotsFor(
              bizDataForService(avail, svc, staffData),
              svc.durationMin,
              dateStr,
              avail.bookings,
              avail.blocked,
              nowMs,
              alt.staffId ?? undefined,
            ).find((s) => s.startsAtMs === alt.startsAtMs)
          : undefined;
      if (slot && slot.freeSeats > 0) {
        proposal = {
          businessId: alt.businessId,
          businessName: alt.businessName,
          businessAddress: alt.businessAddress,
          serviceId: alt.serviceId,
          startsAtMs: alt.startsAtMs,
          serviceLabel: alt.serviceLabel,
          durationMin: alt.durationMin,
          priceCents: alt.priceCents,
          staffId: slot.staffId ?? alt.staffId,
          staffName: slot.staffName ?? alt.staffName,
          partySize: alt.partySize,
          bookedFor: alt.bookedFor,
        };
        assistantMessage = `Goed nieuws — ik heb de eerste vrije plek gevonden voor ${alt.serviceLabel.toLowerCase()}${alt.bookedFor ? ` voor ${alt.bookedFor}` : ""}: ${alt.businessName}${proposal.staffName ? ` (bij ${proposal.staffName})` : ""}. Bekijk hem hieronder en bevestig je boeking.${wishAck}`;
        state = { ...state, pendingAlternative: null };
      } else {
        assistantMessage =
          "Die plek is intussen bezet geraakt. Naar wanneer wil je dan terecht? Bijvoorbeeld: morgen om 16 uur.";
        quickRepliesOverride = quickRepliesFor(state);
        state = { ...state, pendingAlternative: null };
      }
    } else if (isNegative(lastUser.content)) {
      assistantMessage = "Oké, geen probleem. Wanneer wil je dan terecht?";
      quickRepliesOverride = quickRepliesFor({ ...state, timing: null });
      state = { ...state, pendingAlternative: null };
    } else {
      state = { ...state, pendingAlternative: null };
    }
  }

  // Een tijdvenster zonder expliciete timing ("ik kan elke dag na 16 uur")
  // betekent: zo snel mogelijk binnen dat venster. De timing zelf wordt
  // niet opgeslagen, zodat een latere expliciete dag ("morgen") nog werkt.
  const effectiveTiming: TimingPref | null =
    state.timing ?? (state.afterMin != null || state.beforeMin != null ? "asap" : null);

  if (!state.manage && !assistantMessage && state.category && state.templateId && (effectiveTiming || state.onlyDate)) {
    const template = getTemplate(state.category, state.templateId);
    if (template) {
      const nowMs = Date.now();
      const dateList = state.onlyDate ? [state.onlyDate] : datesForTiming(effectiveTiming, nowMs);
      const best = await findEarliestCandidate(
        db,
        state.category,
        state.templateId,
        nowMs,
        dateList ?? undefined,
        state.staffId ?? undefined,
        {
          afterMin: state.afterMin,
          beforeMin: state.beforeMin,
        },
      );
      if (best) {
        // Prijs na korting op de dag van het voorgestelde slot.
        const promos = await loadPromotions(db, [best.avail.biz.id]);
        proposal = {
          businessId: best.avail.biz.id,
          businessName: best.avail.biz.name,
          businessAddress: best.avail.biz.address,
          serviceId: best.service.id,
          startsAtMs: best.slotMs,
          serviceLabel: best.service.label,
          durationMin: best.service.durationMin,
          priceCents: discountedPriceCents(
            best.service.priceCents,
            promos.get(best.avail.biz.id) ?? [],
            best.service.id,
            dateStrOf(brusselsDateOf(best.slotMs)),
          ),
          staffId: best.staffId,
          staffName: best.staffName,
          partySize: state.partySize,
          bookedFor: state.bookedFor,
        };
        assistantMessage = `Goed nieuws — ik heb de eerste vrije plek gevonden voor ${template.label.toLowerCase()}${state.bookedFor ? ` voor ${state.bookedFor}` : ""}${formatTimeWindow(state)}${state.partySize ? ` voor ${state.partySize} personen` : ""}: ${best.avail.biz.name}${best.staffName ? ` (bij ${best.staffName})` : ""}. Bekijk hem hieronder en bevestig je boeking.${wishAck}`;
        state = { ...state, pendingAlternative: null };
      } else {
        // De gekozen medewerker doet deze dienst niet: zeg dat eerlijk in
        // plaats van "nergens een vrije plek", en vraag bij wie dan wel.
        if (state.staffId != null) {
          const linked = await isStaffLinkedToTemplate(db, state.category, state.templateId, state.staffId);
          if (!linked) {
            const staffRows = await db.select().from(schema.staff).where(eq(schema.staff.id, state.staffId));
            const staffName = staffRows[0]?.name.split(" ")[0] ?? "Die medewerker";
            const { names } = await resolveStaff(db, state.category, state.templateId, null);
            assistantMessage = `${staffName} doet geen ${template.label.toLowerCase()}. Bij wie wil je dan terecht?`;
            quickRepliesOverride = names.slice(0, 6);
            state = { ...state, staffId: null, staffNameHint: null, awaitingStaff: true, timing: null };
          }
        }
        if (!assistantMessage) {
          // Geen plek in het gevraagde venster: stel het eerstvolgende
          // vrije slot ná dat venster expliciet als alternatief voor.
          const found = await findAlternative(db, state, effectiveTiming, nowMs);
          if (found) {
            state = { ...state, pendingAlternative: found.alt, timing: null };
            assistantMessage = `${found.windowText} is alles vol, maar ${nlDateTimeLabel(found.alt.startsAtMs)} kan wel — wil je dat?`;
            quickRepliesOverride = ["Ja", "Nee"];
          } else {
            noAvailability = true;
            const whenText = state.onlyDate
              ? `op ${nlDateLabel(state.onlyDate)}`
              : effectiveTiming === "today"
                ? "vandaag"
                : effectiveTiming === "tomorrow"
                  ? "morgen"
                  : effectiveTiming === "day_after_tomorrow"
                    ? "overmorgen"
                    : effectiveTiming === "next_week"
                      ? "volgende week"
                      : effectiveTiming === "weekend"
                        ? "dit weekend"
                        : "de komende twee weken";
            assistantMessage = `Er is ${whenText} helaas nergens een vrije plek voor ${template.label.toLowerCase()}${formatTimeWindow(state)} in je buurt. Wil je een ander moment proberen?`;
            // Alleen de timing resetten: het tijdvenster ("na 16 uur") blijft
            // gelden als de gebruiker daarna een andere dag kiest.
            state = { ...state, timing: null, pendingAlternative: null };
          }
        }
      }
    }
  }
  if (!assistantMessage) assistantMessage = templateQuestion(state);

  return {
    assistantMessage,
    quickReplies:
      proposal ? [] : (quickRepliesOverride ?? (state.manage ? manageQuickReplies : quickRepliesFor(state))),
    state,
    proposal,
    noAvailability,
  };
}

// --- Voor zaken ---------------------------------------------------------------

const registerBusinessRequest = z.object({
  name: z.string().trim().min(2).max(80),
  category: categoryId,
  address: z.string().trim().min(4).max(120),
  blurb: z.string().trim().max(200).optional(),
  contactName: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  phone: z.string().trim().max(24).optional(),
  seats: z.number().int().min(1).max(50),
  city: z.string().trim().min(2).max(80),
  postcode: z.string().trim().max(10).optional(),
  cancelHours: z.number().int().min(0).max(168).optional(),
  bufferMin: z.number().int().min(0).max(60).optional(),
  accessCode: z.string().min(4).max(64),
  services: z.array(serviceInput).min(1).max(30),
  hours: hoursInput.min(1),
});

async function registerBusiness(db: Db, rawArgs: unknown) {
  const args = registerBusinessRequest.parse(rawArgs);
  const email = args.email.toLowerCase();
  const existing = await db.select().from(schema.businesses).where(eq(schema.businesses.email, email));
  if (existing.length > 0) {
    throw new Error("Er is al een zaak aangemeld met dit e-mailadres. Log in via 'Voor zaken'.");
  }
  for (const h of args.hours) {
    if (parseHm(h.close) <= parseHm(h.open)) {
      throw new Error("Het sluitingsuur moet na het openingsuur liggen.");
    }
  }
  validateBreaks(args.hours);
  const nowMs = Date.now();
  let slug = slugify(args.name);
  const clash = await db.select().from(schema.businesses).where(eq(schema.businesses.slug, slug));
  if (clash.length > 0) slug = `${slug}-${Math.floor(nowMs / 1000) % 100000}`;
  const inserted = await db
    .insert(schema.businesses)
    .values({
      slug,
      name: args.name,
      category: args.category,
      address: args.address,
      blurb: args.blurb ?? "",
      contactName: args.contactName,
      email,
      phone: args.phone ?? null,
      seats: args.seats,
      city: args.city,
      postcode: args.postcode ?? null,
      cancelHours: args.cancelHours ?? 24,
      bufferMin: args.bufferMin ?? 0,
      accessCodeHash: hashAccessCode(slug, args.accessCode),
      trialEndsAt: nowMs + 30 * 24 * 3600_000,
    })
    .returning();
  const biz = inserted[0];
  if (!biz) throw new Error("Aanmelden is niet gelukt. Probeer het opnieuw.");
  for (const s of args.services) {
    await db.insert(schema.services).values({
      businessId: biz.id,
      templateId: s.templateId ?? null,
      label: s.label,
      durationMin: s.durationMin,
      priceCents: s.priceCents ?? null,
      bufferMin: s.bufferMin ?? null,
    });
  }
  for (const h of args.hours) {
    await db.insert(schema.openingHours).values({
      businessId: biz.id,
      weekday: h.weekday,
      openMin: parseHm(h.open),
      closeMin: parseHm(h.close),
      breakStartMin: h.breakStart !== undefined ? parseHm(h.breakStart) : null,
      breakEndMin: h.breakEnd !== undefined ? parseHm(h.breakEnd) : null,
    });
  }
  return { business: toBusinessOut(biz) };
}

const loginBusinessRequest = z.object({
  email: z.string().trim().email().max(120),
  accessCode: z.string().min(1).max(64),
});

async function loginBusiness(db: Db, rawArgs: unknown) {
  const args = loginBusinessRequest.parse(rawArgs);
  const rows = await db
    .select()
    .from(schema.businesses)
    .where(eq(schema.businesses.email, args.email.toLowerCase()));
  if (rows.length === 0) throw new Error("E-mailadres of toegangscode klopt niet.");
  // Een vestiging deelt de code van haar hoofdvestiging: haar hash is
  // berekend met de slug van de hoofdvestiging. Controleer elke rij met
  // haar eigen slug, en een vestiging ook met de slug van haar parent.
  const byId = new Map(rows.map((r) => [r.id, r]));
  const matching = rows.filter((r) => {
    if (hashAccessCode(r.slug, args.accessCode) === r.accessCodeHash) return true;
    const parent = r.parentBusinessId !== null ? byId.get(r.parentBusinessId) : undefined;
    return parent !== undefined && hashAccessCode(parent.slug, args.accessCode) === r.accessCodeHash;
  });
  // Bij meerdere treffers: log in op de hoofdvestiging (niet op een
  // vestiging); het dashboard toont de vestigingen om te wisselen.
  const biz = matching.find((r) => r.parentBusinessId === null) ?? matching[0];
  if (!biz) {
    throw new Error("E-mailadres of toegangscode klopt niet.");
  }
  return { business: toBusinessOut(biz) };
}

const getBusinessDashboardRequest = z.object({ ...authFields });

async function getBusinessDashboard(db: Db, rawArgs: unknown) {
  const args = getBusinessDashboardRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  await materializeRecurring(db, [biz.id], Date.now());
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.businessId, biz.id));
  const hourRows = await db
    .select()
    .from(schema.openingHours)
    .where(eq(schema.openingHours.businessId, biz.id))
    .orderBy(asc(schema.openingHours.weekday), asc(schema.openingHours.openMin));
  const blockedRows = await db
    .select()
    .from(schema.blockedPeriods)
    .where(eq(schema.blockedPeriods.businessId, biz.id))
    .orderBy(asc(schema.blockedPeriods.startsAt));
  const closureRows = await db
    .select()
    .from(schema.businessClosures)
    .where(eq(schema.businessClosures.businessId, biz.id))
    .orderBy(asc(schema.businessClosures.startDate));
  const bookingRows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.businessId, biz.id))
    .orderBy(asc(schema.bookings.startsAt));
  const staffData = await loadStaffData(db, [biz.id]);
  const staffIds = (staffData.staffByBusiness.get(biz.id) ?? []).map((s) => s.id);
  const staffBlockRows =
    staffIds.length > 0
      ? await db
          .select()
          .from(schema.staffBlocks)
          .where(inArray(schema.staffBlocks.staffId, staffIds))
          .orderBy(asc(schema.staffBlocks.startsAt))
      : [];
  const reviewed = await reviewedBookingIds(
    db,
    bookingRows.map((b) => b.id),
  );
  const photoRows = await db
    .select()
    .from(schema.businessPhotos)
    .where(eq(schema.businessPhotos.businessId, biz.id))
    .orderBy(asc(schema.businessPhotos.createdAt));
  const vacationRows =
    staffIds.length > 0
      ? await db
          .select()
          .from(schema.staffVacations)
          .where(inArray(schema.staffVacations.staffId, staffIds))
          .orderBy(asc(schema.staffVacations.startDate))
      : [];
  // Eerstvolgende Belgische feestdagen (voor de feestdagen-schakelaar
  // in het dashboard): de lijst leeft in engine.ts en wordt elk jaar
  // opnieuw berekend, zodat de zaak nooit handmatig hoeft bij te houden
  // wanneer Pasen of Pinksteren valt.
  const upcomingHolidays: BelgianHoliday[] = upcomingBelgianHolidays(
    dateStrOf(brusselsDateOf(Date.now())),
    6,
  );
  // Vestigingen van deze zaak (batch 6): de hoofdvestiging en haar
  // vestigingen, zodat de zaak vanuit het dashboard kan wisselen.
  const root = await rootBusiness(db, biz);
  const branchRows = await db
    .select()
    .from(schema.businesses)
    .where(eq(schema.businesses.parentBusinessId, root.id))
    .orderBy(asc(schema.businesses.name));
  return {
    business: toBusinessOut(biz),
    parentBusinessId: biz.parentBusinessId,
    rootBusiness: toBranchOut(root),
    branches: branchRows.map(toBranchOut),
    services: svcRows.map((s) => toServiceOut(s, staffIdsForService(s.id, staffData))),
    hours: hourRows.map((h) => ({
      weekday: h.weekday,
      open: hmOf(h.openMin),
      close: hmOf(h.closeMin),
      breakStart: h.breakStartMin !== null ? hmOf(h.breakStartMin) : null,
      breakEnd: h.breakEndMin !== null ? hmOf(h.breakEndMin) : null,
    })),
    blocked: blockedRows.map((b) => ({
      id: b.id,
      startsAtMs: b.startsAt,
      endsAtMs: b.endsAt,
      reason: b.reason,
    })),
    closures: closureRows.map((c) => ({
      id: c.id,
      startDate: c.startDate,
      endDate: c.endDate,
      reason: c.reason,
    })),
    bookings: bookingRows.map((b) => ({
      ...toBookingOut(b, reviewed.has(b.id)),
      // Interne notitie (batch 7): alleen in het dashboard van de zaak.
      // toBookingOut geeft hem bewust niet terug, zodat de klant hem
      // nergens kan zien.
      internalNote: b.internalNote,
    })),
    staff: (staffData.staffByBusiness.get(biz.id) ?? []).map(toStaffOut),
    photos: photoRows.map((p) => ({ id: p.id, dataUri: p.dataUri, createdAtMs: p.createdAt })),
    staffBlocks: staffBlockRows.map((b) => ({
      id: b.id,
      staffId: b.staffId,
      startsAtMs: b.startsAt,
      endsAtMs: b.endsAt,
      reason: b.reason,
    })),
    staffVacations: vacationRows.map((v) => ({
      id: v.id,
      staffId: v.staffId,
      startDate: v.startDate,
      endDate: v.endDate,
      reason: v.reason,
    })),
    upcomingHolidays,
  };
}

const updateBusinessProfileRequest = z.object({
  ...authFields,
  name: z.string().trim().min(2).max(80).optional(),
  address: z.string().trim().min(4).max(120).optional(),
  blurb: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(24).nullable().optional(),
  seats: z.number().int().min(1).max(50).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  postcode: z.string().trim().max(10).nullable().optional(),
  cancelHours: z.number().int().min(0).max(168).optional(),
  bufferMin: z.number().int().min(0).max(60).optional(),
  status: z.enum(["actief", "gepauzeerd"]).optional(),
  /** Maximum aantal personen per online boeking (restaurants). */
  maxPartySize: z.number().int().min(1).max(50).optional(),
  /** Eigen accentkleur (#RRGGBB, null = standaardkleur). */
  accentColor: z.string().trim().max(7).nullable().optional(),
  /** Eigen logo als data-URI (null = geen logo). */
  logoDataUri: z.string().max(MAX_PHOTO_DATA_URI_LENGTH).nullable().optional(),
  /** Belgische feestdagen automatisch gesloten. */
  holidaysClosed: z.boolean().optional(),
});

async function updateBusinessProfile(db: Db, rawArgs: unknown) {
  const args = updateBusinessProfileRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const patch: Partial<typeof schema.businesses.$inferInsert> = {};
  if (args.name !== undefined) patch.name = args.name;
  if (args.address !== undefined) patch.address = args.address;
  if (args.blurb !== undefined) patch.blurb = args.blurb;
  if (args.phone !== undefined) patch.phone = args.phone;
  if (args.seats !== undefined) patch.seats = args.seats;
  if (args.city !== undefined) patch.city = args.city;
  if (args.postcode !== undefined) patch.postcode = args.postcode;
  if (args.cancelHours !== undefined) patch.cancelHours = args.cancelHours;
  if (args.bufferMin !== undefined) patch.bufferMin = args.bufferMin;
  if (args.status !== undefined) patch.status = args.status;
  if (args.maxPartySize !== undefined) patch.maxPartySize = args.maxPartySize;
  if (args.accentColor !== undefined) {
    const err = validateAccentColor(args.accentColor);
    if (err) throw new Error(err);
    patch.accentColor = args.accentColor === null ? null : args.accentColor.trim();
  }
  if (args.logoDataUri !== undefined) {
    if (args.logoDataUri !== null) {
      const err = validatePhotoDataUri(args.logoDataUri);
      if (err) throw new Error(err);
    }
    patch.logoDataUri = args.logoDataUri;
  }
  if (args.holidaysClosed !== undefined) patch.holidaysClosed = args.holidaysClosed;
  if (Object.keys(patch).length === 0) return { business: toBusinessOut(biz) };
  const updated = await db
    .update(schema.businesses)
    .set(patch)
    .where(eq(schema.businesses.id, biz.id))
    .returning();
  const row = updated[0] ?? biz;
  return { business: toBusinessOut(row) };
}

const updateOpeningHoursRequest = z.object({ ...authFields, hours: hoursInput });

async function updateOpeningHours(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = updateOpeningHoursRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  for (const h of args.hours) {
    if (parseHm(h.close) <= parseHm(h.open)) {
      throw new Error("Het sluitingsuur moet na het openingsuur liggen.");
    }
  }
  validateBreaks(args.hours);
  await db.delete(schema.openingHours).where(eq(schema.openingHours.businessId, biz.id));
  for (const h of args.hours) {
    await db.insert(schema.openingHours).values({
      businessId: biz.id,
      weekday: h.weekday,
      openMin: parseHm(h.open),
      closeMin: parseHm(h.close),
      breakStartMin: h.breakStart !== undefined ? parseHm(h.breakStart) : null,
      breakEndMin: h.breakEnd !== undefined ? parseHm(h.breakEnd) : null,
    });
  }
  return { ok: true as const };
}

const addServiceRequest = z.object({
  ...authFields,
  service: serviceInput,
  staffIds: z.array(z.number().int().positive()).max(50).optional(),
});

async function addService(db: Db, rawArgs: unknown) {
  const args = addServiceRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const staffIds = args.staffIds ?? [];
  await validateServiceStaffIds(db, biz.id, staffIds);
  const inserted = await db
    .insert(schema.services)
    .values({
      businessId: biz.id,
      templateId: args.service.templateId ?? null,
      label: args.service.label,
      durationMin: args.service.durationMin,
      priceCents: args.service.priceCents ?? null,
      bufferMin: args.service.bufferMin ?? null,
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Dienst toevoegen is niet gelukt.");
  if (staffIds.length > 0) await setServiceStaff(db, row.id, staffIds);
  return { service: toServiceOut(row, staffIds) };
}

const updateServiceRequest = z.object({
  ...authFields,
  serviceId: z.number().int().positive(),
  label: z.string().trim().min(1).max(80).optional(),
  durationMin: z.number().int().min(10).max(480).optional(),
  priceCents: z.number().int().min(0).max(100000).nullable().optional(),
  bufferMin: z.number().int().min(0).max(60).nullable().optional(),
  staffIds: z.array(z.number().int().positive()).max(50).optional(),
  active: z.boolean().optional(),
});

async function updateService(db: Db, rawArgs: unknown) {
  const args = updateServiceRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
  const svc = rows[0];
  if (!svc || svc.businessId !== biz.id) throw new Error("Dienst niet gevonden bij deze zaak.");
  const patch: Partial<typeof schema.services.$inferInsert> = {};
  if (args.label !== undefined) patch.label = args.label;
  if (args.durationMin !== undefined) patch.durationMin = args.durationMin;
  if (args.priceCents !== undefined) patch.priceCents = args.priceCents;
  if (args.bufferMin !== undefined) patch.bufferMin = args.bufferMin;
  if (args.active !== undefined) patch.active = args.active;
  if (Object.keys(patch).length > 0) {
    await db.update(schema.services).set(patch).where(eq(schema.services.id, svc.id));
  }
  let staffIds: number[] | undefined;
  if (args.staffIds !== undefined) {
    await validateServiceStaffIds(db, biz.id, args.staffIds);
    await setServiceStaff(db, svc.id, args.staffIds);
    staffIds = args.staffIds;
  }
  const updated = await db.select().from(schema.services).where(eq(schema.services.id, svc.id));
  const row = updated[0] ?? svc;
  if (staffIds === undefined) {
    const staffData = await loadStaffData(db, [biz.id]);
    staffIds = staffIdsForService(row.id, staffData);
  }
  return { service: toServiceOut(row, staffIds) };
}

const deleteServiceRequest = z.object({ ...authFields, serviceId: z.number().int().positive() });

async function deleteService(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = deleteServiceRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
  const svc = rows[0];
  if (!svc || svc.businessId !== biz.id) throw new Error("Dienst niet gevonden bij deze zaak.");
  // Een dienst die in een pakket zit, kan niet zomaar weg: het pakket
  // zou dan onboekbaar worden. Verwijder hem eerst uit het pakket.
  const pkgLinks = await db
    .select()
    .from(schema.packageServices)
    .where(eq(schema.packageServices.serviceId, svc.id))
    .limit(1);
  if (pkgLinks.length > 0) {
    const pkgRows = await db.select().from(schema.packages).where(eq(schema.packages.id, pkgLinks[0]!.packageId));
    const pkgLabel = pkgRows[0]?.label ?? "een pakket";
    throw new Error(
      `Deze dienst zit in het pakket "${pkgLabel}". Verwijder hem eerst uit het pakket (of schakel het pakket uit) voor je de dienst verwijdert.`,
    );
  }
  await db.delete(schema.serviceStaff).where(eq(schema.serviceStaff.serviceId, svc.id));
  await db.delete(schema.services).where(eq(schema.services.id, svc.id));
  return { ok: true as const };
}

const addBlockedPeriodRequest = z.object({
  ...authFields,
  startsAtMs: z.number().int().positive(),
  endsAtMs: z.number().int().positive(),
  reason: z.string().trim().max(120).optional(),
});

async function addBlockedPeriod(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = addBlockedPeriodRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  if (args.endsAtMs <= args.startsAtMs) throw new Error("Het einde moet na het begin liggen.");
  await db.insert(schema.blockedPeriods).values({
    businessId: biz.id,
    startsAt: args.startsAtMs,
    endsAt: args.endsAtMs,
    reason: args.reason ?? "",
  });
  return { ok: true as const };
}

const removeBlockedPeriodRequest = z.object({ ...authFields, blockedId: z.number().int().positive() });

async function removeBlockedPeriod(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeBlockedPeriodRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db
    .select()
    .from(schema.blockedPeriods)
    .where(eq(schema.blockedPeriods.id, args.blockedId));
  const row = rows[0];
  if (!row || row.businessId !== biz.id) throw new Error("Geblokkeerde periode niet gevonden.");
  await db.delete(schema.blockedPeriods).where(eq(schema.blockedPeriods.id, row.id));
  return { ok: true as const };
}

// --- Sluitingsdagen (vakantie, …) ---------------------------------------------------

const addBusinessClosureRequest = z.object({
  ...authFields,
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().max(120).optional(),
});

async function addBusinessClosure(db: Db, rawArgs: unknown) {
  const args = addBusinessClosureRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  if (args.endDate < args.startDate) {
    throw new Error("De einddatum moet op of na de startdatum liggen.");
  }
  const today = dateStrOf(brusselsDateOf(Date.now()));
  if (args.endDate < today) throw new Error("De sluitingsperiode ligt in het verleden.");
  const inserted = await db
    .insert(schema.businessClosures)
    .values({
      businessId: biz.id,
      startDate: args.startDate,
      endDate: args.endDate,
      reason: args.reason ?? "",
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Sluitingsdag toevoegen is niet gelukt.");
  return { closure: { id: row.id, startDate: row.startDate, endDate: row.endDate, reason: row.reason } };
}

const removeBusinessClosureRequest = z.object({ ...authFields, closureId: z.number().int().positive() });

async function removeBusinessClosure(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeBusinessClosureRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db
    .select()
    .from(schema.businessClosures)
    .where(eq(schema.businessClosures.id, args.closureId));
  const row = rows[0];
  if (!row || row.businessId !== biz.id) throw new Error("Sluitingsperiode niet gevonden.");
  await db.delete(schema.businessClosures).where(eq(schema.businessClosures.id, row.id));
  return { ok: true as const };
}

// --- Medewerkers, klanten en statistieken -------------------------------------

const addStaffRequest = z.object({
  ...authFields,
  name: z.string().trim().min(2).max(80),
  role: z.string().trim().max(80).optional(),
});

async function addStaff(db: Db, rawArgs: unknown) {
  const args = addStaffRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const inserted = await db
    .insert(schema.staff)
    .values({ businessId: biz.id, name: args.name, role: args.role ?? "" })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Medewerker toevoegen is niet gelukt.");
  return { staff: toStaffOut(row) };
}

const updateStaffRequest = z.object({
  ...authFields,
  staffId: z.number().int().positive(),
  name: z.string().trim().min(2).max(80).optional(),
  role: z.string().trim().max(80).optional(),
  active: z.boolean().optional(),
});

async function updateStaff(db: Db, rawArgs: unknown) {
  const args = updateStaffRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.staff).where(eq(schema.staff.id, args.staffId));
  const member = rows[0];
  if (!member || member.businessId !== biz.id) throw new Error("Medewerker niet gevonden bij deze zaak.");
  const patch: Partial<typeof schema.staff.$inferInsert> = {};
  if (args.name !== undefined) patch.name = args.name;
  if (args.role !== undefined) patch.role = args.role;
  if (args.active !== undefined) patch.active = args.active;
  if (Object.keys(patch).length > 0) {
    await db.update(schema.staff).set(patch).where(eq(schema.staff.id, member.id));
  }
  const updated = await db.select().from(schema.staff).where(eq(schema.staff.id, member.id));
  const row = updated[0] ?? member;
  return { staff: toStaffOut(row) };
}

const deleteStaffRequest = z.object({ ...authFields, staffId: z.number().int().positive() });

async function deleteStaff(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = deleteStaffRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.staff).where(eq(schema.staff.id, args.staffId));
  const member = rows[0];
  if (!member || member.businessId !== biz.id) throw new Error("Medewerker niet gevonden bij deze zaak.");
  const future = await db
    .select()
    .from(schema.bookings)
    .where(
      and(
        eq(schema.bookings.staffId, member.id),
        eq(schema.bookings.status, "confirmed"),
        gte(schema.bookings.startsAt, Date.now()),
      ),
    )
    .limit(1);
  if (future.length > 0) {
    throw new Error("Deze medewerker heeft nog toekomstige boekingen en kan niet verwijderd worden.");
  }
  await db.delete(schema.serviceStaff).where(eq(schema.serviceStaff.staffId, member.id));
  await db.delete(schema.staffBlocks).where(eq(schema.staffBlocks.staffId, member.id));
  await db.delete(schema.staffVacations).where(eq(schema.staffVacations.staffId, member.id));
  await db.delete(schema.staff).where(eq(schema.staff.id, member.id));
  return { ok: true as const };
}

const addStaffBlockRequest = z.object({
  ...authFields,
  staffId: z.number().int().positive(),
  startsAtMs: z.number().int().positive(),
  endsAtMs: z.number().int().positive(),
  reason: z.string().trim().max(120).optional(),
});

async function addStaffBlock(db: Db, rawArgs: unknown) {
  const args = addStaffBlockRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.staff).where(eq(schema.staff.id, args.staffId));
  const member = rows[0];
  if (!member || member.businessId !== biz.id) throw new Error("Medewerker niet gevonden bij deze zaak.");
  if (args.endsAtMs <= args.startsAtMs) throw new Error("Het einde moet na het begin liggen.");
  const inserted = await db
    .insert(schema.staffBlocks)
    .values({
      staffId: member.id,
      startsAt: args.startsAtMs,
      endsAt: args.endsAtMs,
      reason: args.reason ?? "",
    })
    .returning();
  const block = inserted[0];
  if (!block) throw new Error("Blokkade toevoegen is niet gelukt.");
  return {
    block: {
      id: block.id,
      staffId: block.staffId,
      startsAtMs: block.startsAt,
      endsAtMs: block.endsAt,
      reason: block.reason,
    },
  };
}

const removeStaffBlockRequest = z.object({ ...authFields, staffBlockId: z.number().int().positive() });

async function removeStaffBlock(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeStaffBlockRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.staffBlocks).where(eq(schema.staffBlocks.id, args.staffBlockId));
  const block = rows[0];
  if (!block) throw new Error("Blokkade niet gevonden.");
  const memberRows = await db.select().from(schema.staff).where(eq(schema.staff.id, block.staffId));
  const member = memberRows[0];
  if (!member || member.businessId !== biz.id) throw new Error("Blokkade niet gevonden.");
  await db.delete(schema.staffBlocks).where(eq(schema.staffBlocks.id, block.id));
  return { ok: true as const };
}

// --- Vakantie per medewerker ------------------------------------------------------
// Zoals de sluitingsdagen van een zaak, maar dan per medewerker: in de
// vakantieperiode is die medewerker niet boekbaar (de slotzoektocht,
// "Eerst vrij" en de chat slaan hem automatisch over), zonder dat de
// hele zaak hoeft te sluiten.

const addStaffVacationRequest = z.object({
  ...authFields,
  staffId: z.number().int().positive(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().max(120).optional(),
});

async function addStaffVacation(db: Db, rawArgs: unknown) {
  const args = addStaffVacationRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.staff).where(eq(schema.staff.id, args.staffId));
  const member = rows[0];
  if (!member || member.businessId !== biz.id) throw new Error("Medewerker niet gevonden bij deze zaak.");
  if (args.endDate < args.startDate) {
    throw new Error("De einddatum moet op of na de startdatum liggen.");
  }
  const today = dateStrOf(brusselsDateOf(Date.now()));
  if (args.endDate < today) throw new Error("De vakantieperiode ligt in het verleden.");
  const inserted = await db
    .insert(schema.staffVacations)
    .values({
      staffId: member.id,
      startDate: args.startDate,
      endDate: args.endDate,
      reason: args.reason ?? "",
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Vakantie toevoegen is niet gelukt.");
  return {
    vacation: { id: row.id, staffId: row.staffId, startDate: row.startDate, endDate: row.endDate, reason: row.reason },
  };
}

const removeStaffVacationRequest = z.object({ ...authFields, vacationId: z.number().int().positive() });

async function removeStaffVacation(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeStaffVacationRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db
    .select()
    .from(schema.staffVacations)
    .where(eq(schema.staffVacations.id, args.vacationId));
  const vacation = rows[0];
  if (!vacation) throw new Error("Vakantie niet gevonden.");
  const memberRows = await db.select().from(schema.staff).where(eq(schema.staff.id, vacation.staffId));
  const member = memberRows[0];
  if (!member || member.businessId !== biz.id) throw new Error("Vakantie niet gevonden.");
  await db.delete(schema.staffVacations).where(eq(schema.staffVacations.id, vacation.id));
  return { ok: true as const };
}

const getCustomersRequest = z.object({ ...authFields });

async function getCustomers(db: Db, rawArgs: unknown) {
  const args = getCustomersRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const bookingRows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.businessId, biz.id))
    .orderBy(asc(schema.bookings.startsAt));
  const knownRows = await db.select().from(schema.customers).where(eq(schema.customers.businessId, biz.id));
  const known = new Map(knownRows.map((c) => [c.phone, c]));
  const grouped = new Map<
    string,
    { bookingCount: number; lastBookingMs: number; noShowCount: number; lastName: string }
  >();
  for (const b of bookingRows) {
    const phone = normalizePhone(b.customerPhone);
    const g = grouped.get(phone) ?? { bookingCount: 0, lastBookingMs: 0, noShowCount: 0, lastName: "" };
    g.bookingCount += 1;
    g.lastBookingMs = Math.max(g.lastBookingMs, b.startsAt);
    if (b.noShow) g.noShowCount += 1;
    g.lastName = b.customerName;
    grouped.set(phone, g);
  }
  const customers = [...grouped.entries()]
    .map(([phone, g]) => {
      const c = known.get(phone);
      return {
        phone,
        name: c && c.name !== "" ? c.name : g.lastName,
        notes: c?.notes ?? "",
        bookingCount: g.bookingCount,
        lastBookingMs: g.lastBookingMs,
        noShowCount: g.noShowCount,
        /** Markering van de zaak: deze klant kwam minstens 2× niet opdagen. */
        flagged: c?.flaggedNoShow ?? false,
      };
    })
    .sort((a, b) => b.lastBookingMs - a.lastBookingMs);
  return { customers };
}

const updateCustomerNoteRequest = z.object({
  ...authFields,
  phone: z.string().trim().min(6).max(24),
  notes: z.string().trim().max(1000),
  name: z.string().trim().max(80).optional(),
});

async function updateCustomerNote(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = updateCustomerNoteRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const phone = normalizePhone(args.phone);
  const existing = await db
    .select()
    .from(schema.customers)
    .where(and(eq(schema.customers.businessId, biz.id), eq(schema.customers.phone, phone)));
  if (existing.length > 0) {
    const patch: Partial<typeof schema.customers.$inferInsert> = { notes: args.notes };
    if (args.name !== undefined) patch.name = args.name;
    await db.update(schema.customers).set(patch).where(eq(schema.customers.id, existing[0]!.id));
  } else {
    await db.insert(schema.customers).values({
      businessId: biz.id,
      phone,
      name: args.name ?? "",
      notes: args.notes,
    });
  }
  return { ok: true as const };
}

/** Waarschuwingstekst als de klant bij deze zaak gemarkeerd staat als
 *  no-show-klant (minstens 2× niet komen opdagen), anders null. De
 *  boeking zelf gaat gewoon door: de markering blokkeert niets, ze
 *  vraagt de klant alleen om zeker te komen of op tijd te annuleren. */
async function noShowWarningFor(db: Db, businessId: number, phone: string): Promise<string | null> {
  const rows = await db
    .select()
    .from(schema.customers)
    .where(
      and(
        eq(schema.customers.businessId, businessId),
        eq(schema.customers.phone, normalizePhone(phone)),
      ),
    );
  if (rows[0]?.flaggedNoShow) {
    return "Je bent bij deze zaak al twee keer niet komen opdagen. Kom je deze keer zeker? Zo niet, annuleer dan op tijd.";
  }
  return null;
}

const markNoShowRequest = z.object({
  ...authFields,
  bookingId: z.number().int().positive(),
  noShow: z.boolean(),
});

async function markNoShow(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = markNoShowRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, args.bookingId));
  const row = rows[0];
  if (!row || row.businessId !== biz.id) throw new Error("Boeking niet gevonden in jouw agenda.");
  await db.update(schema.bookings).set({ noShow: args.noShow }).where(eq(schema.bookings.id, row.id));
  return { ok: true as const };
}

// --- Interne notitie bij een boeking (batch 7) ------------------------------------

/** De zaak schrijft, bewerkt of verwijdert een interne notitie bij een
 *  boeking ("komt altijd te laat", "lievelingsstoel"). De notitie is
 *  alleen zichtbaar in het dashboard van de zaak — nooit voor de klant:
 *  geen enkele klantactie geeft internalNote terug. Een lege notitie
 *  verwijdert de notitie. */
const setBookingNoteRequest = z.object({
  ...authFields,
  bookingId: z.number().int().positive(),
  note: z.string().trim().max(200),
});

async function setBookingNote(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = setBookingNoteRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, args.bookingId));
  const row = rows[0];
  if (!row || row.businessId !== biz.id) throw new Error("Boeking niet gevonden in jouw agenda.");
  await db.update(schema.bookings).set({ internalNote: args.note }).where(eq(schema.bookings.id, row.id));
  return { ok: true as const };
}

// --- No-show-beleid (batch 5) -------------------------------------------------------

/** Aantal keer dat een klant (telefoonnummer) bij deze zaak niet is
 *  komen opdagen. Telt alle boekingen met noShow = true. */
async function countCustomerNoShows(db: Db, businessId: number, phone: string): Promise<number> {
  const rows = await db
    .select()
    .from(schema.bookings)
    .where(
      and(
        eq(schema.bookings.businessId, businessId),
        eq(schema.bookings.customerPhone, normalizePhone(phone)),
      ),
    );
  return rows.filter((b) => b.noShow).length;
}

const setCustomerNoShowFlagRequest = z.object({
  ...authFields,
  phone: z.string().trim().min(6).max(24),
  flagged: z.boolean(),
});

/** Aantal keer niet komen opdagen waarna de zaak een klant mag
 *  markeren als no-show-klant. */
export const NO_SHOW_FLAG_MIN = 2;

/** True als de zaak deze klant mag markeren (minstens 2× niet komen
 *  opdagen). Weghalen kan altijd, daarvoor is deze functie niet nodig. */
export function canFlagNoShow(noShowCount: number): boolean {
  return noShowCount >= NO_SHOW_FLAG_MIN;
}

/** Markeert een klant als no-show-klant (of haalt de markering weg).
 *  Markeren kan pas na twee keer niet komen opdagen; weghalen kan
 *  altijd. De markering blokkeert niets: bij een nieuwe boeking van
 *  die klant zegt de chat het netjes (zie noShowWarningFor) en ziet de
 *  zaak de markering in het klantenoverzicht. */
async function setCustomerNoShowFlag(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = setCustomerNoShowFlagRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const phone = normalizePhone(args.phone);
  if (args.flagged) {
    const count = await countCustomerNoShows(db, biz.id, phone);
    if (!canFlagNoShow(count)) {
      throw new Error(
        `Markeren kan pas na twee keer niet komen opdagen. Deze klant is tot nu toe ${count}× niet gekomen.`,
      );
    }
  }
  const existing = await db
    .select()
    .from(schema.customers)
    .where(and(eq(schema.customers.businessId, biz.id), eq(schema.customers.phone, phone)));
  if (existing.length > 0) {
    await db
      .update(schema.customers)
      .set({ flaggedNoShow: args.flagged })
      .where(eq(schema.customers.id, existing[0]!.id));
  } else {
    await db.insert(schema.customers).values({
      businessId: biz.id,
      phone,
      name: "",
      notes: "",
      flaggedNoShow: args.flagged,
    });
  }
  return { ok: true as const };
}

const getStatsRequest = z.object({
  ...authFields,
  period: z.enum(["week", "month"]).optional(),
});

// --- Drukste uren en dagen (batch 5) ----------------------------------------------

/** Drukste uren en dagen uit boekingen: per startuur en per weekdag,
 *  drukste eerst. Geannuleerde boekingen tellen niet mee (die geven de
 *  plek weer vrij); een no-show telt wel mee — het tijdslot was wel
 *  degelijk bezet. Lege invoer geeft lege lijsten (geen crash). */
export function computeBusyStats(bookings: { startsAt: number; status: string; noShow: boolean }[]): {
  busyHours: { hour: number; count: number }[];
  busyWeekdays: { weekday: number; count: number }[];
} {
  const hourCounts = new Map<number, number>();
  const weekdayCounts = new Map<number, number>();
  for (const b of bookings) {
    if (b.status === "cancelled") continue;
    const hour = Math.floor(parseHm(hmOfMs(b.startsAt)) / 60);
    hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
    const wd = weekdayOf(dateStrOf(brusselsDateOf(b.startsAt)));
    weekdayCounts.set(wd, (weekdayCounts.get(wd) ?? 0) + 1);
  }
  const busyHours = [...hourCounts.entries()]
    .map(([hour, count]) => ({ hour, count }))
    .sort((a, b) => b.count - a.count || a.hour - b.hour);
  const busyWeekdays = [...weekdayCounts.entries()]
    .map(([weekday, count]) => ({ weekday, count }))
    .sort((a, b) => b.count - a.count || a.weekday - b.weekday);
  return { busyHours, busyWeekdays };
}

async function getStats(db: Db, rawArgs: unknown) {
  const args = getStatsRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const days = args.period === "week" ? 7 : 30;
  const nowMs = Date.now();
  const todayStr = dateStrOf(brusselsDateOf(nowMs));
  const startStr = addDays(todayStr, -(days - 1));
  const periodDates: string[] = [];
  for (let i = 0; i < days; i++) periodDates.push(addDays(startStr, i));
  const inPeriod = (ms: number) => {
    const d = dateStrOf(brusselsDateOf(ms));
    return d >= startStr && d <= todayStr;
  };

  const bookingRows = await db.select().from(schema.bookings).where(eq(schema.bookings.businessId, biz.id));
  const hourRows = await db.select().from(schema.openingHours).where(eq(schema.openingHours.businessId, biz.id));

  const revenueByDay = periodDates.map((date) => ({ date, cents: 0 }));
  const revenueMap = new Map(revenueByDay.map((d) => [d.date, d]));
  let revenueTotalCents = 0;
  let bookedMin = 0;
  let upcomingCount = 0;
  let cancelledCount = 0;
  let noShowCount = 0;
  const serviceCounts = new Map<string, number>();
  const periodBookings: { startsAt: number; status: string; noShow: boolean }[] = [];
  for (const b of bookingRows) {
    if (b.status === "confirmed" && b.startsAt > nowMs) upcomingCount += 1;
    if (!inPeriod(b.startsAt)) continue;
    if (b.status === "cancelled") {
      cancelledCount += 1;
      continue;
    }
    periodBookings.push(b);
    if (b.noShow) noShowCount += 1;
    bookedMin += b.durationMin;
    const cents = b.priceCents ?? 0;
    revenueTotalCents += cents;
    const day = revenueMap.get(dateStrOf(brusselsDateOf(b.startsAt)));
    if (day) day.cents += cents;
    serviceCounts.set(b.serviceLabel, (serviceCounts.get(b.serviceLabel) ?? 0) + 1);
  }

  // Openingsminuten in de periode: per dag (sluiten - openen - pauzes) x seats.
  let openingMin = 0;
  for (const date of periodDates) {
    const wd = weekdayOf(date);
    for (const h of hourRows) {
      if (h.weekday !== wd) continue;
      let mins = h.closeMin - h.openMin;
      if (h.breakStartMin !== null && h.breakEndMin !== null) mins -= h.breakEndMin - h.breakStartMin;
      openingMin += mins * biz.seats;
    }
  }
  const occupancyRate =
    openingMin > 0 ? Math.min(1, Math.round((bookedMin / openingMin) * 100) / 100) : 0;
  const popularServices = [...serviceCounts.entries()]
    .map(([serviceLabel, count]) => ({ serviceLabel, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
  // Drukste uren en dagen, drukste eerst (alleen uren/dagen met
  // minstens één boeking). De klant leest eraan af wanneer er extra
  // volk nodig is.
  const { busyHours, busyWeekdays } = computeBusyStats(periodBookings);
  // Omzet per medewerker (batch 6): alleen bevestigde, niet-no-show
  // boekingen tellen mee (zoals bij de CSV-export).
  const staffRows = await db.select().from(schema.staff).where(eq(schema.staff.businessId, biz.id));
  const revenueByStaff = computeRevenueByStaff(
    bookingRows.map((b) => ({
      startsAt: b.startsAt,
      status: b.status,
      noShow: b.noShow,
      priceCents: b.priceCents,
      staffId: b.staffId,
      staffName: b.staffName,
    })),
    staffRows.map((s) => ({ id: s.id, name: s.name })),
    startStr,
    todayStr,
  );

  return {
    revenueByDay,
    revenueTotalCents,
    occupancyRate,
    popularServices,
    busyHours,
    busyWeekdays,
    revenueByStaff,
    upcomingCount,
    cancelledCount,
    noShowCount,
  };
}

const cancelBusinessBookingRequest = z.object({ ...authFields, bookingId: z.number().int().positive() });

async function cancelBusinessBooking(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = cancelBusinessBookingRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, args.bookingId));
  const row = rows[0];
  if (!row || row.businessId !== biz.id) throw new Error("Boeking niet gevonden in jouw agenda.");
  if (row.status === "cancelled") throw new Error("Deze boeking was al geannuleerd.");
  await db
    .update(schema.bookings)
    .set({ status: "cancelled", cancelledBy: "business" })
    .where(eq(schema.bookings.id, row.id));
  return { ok: true as const };
}

// --- Batch 3: CSV-export, kortingsacties, foto's, reacties op reviews -------------

/** CSV-cel escapen (puntkomma-scheidingsteken, Nederlandse Excel-conventie). */
export function csvEscape(value: string): string {
  if (/[";\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export interface CsvBookingRow {
  date: string;
  time: string;
  customerName: string;
  customerPhone: string;
  serviceLabel: string;
  staffName: string;
  priceCents: number | null;
  status: "Bevestigd" | "Geannuleerd" | "No-show";
}

/** Boekingen als CSV-tekst (puntkomma's, prijzen met komma-decimaal).
 *  Geannuleerde boekingen staan er ook in (status "Geannuleerd"); de
 *  omzet telt alleen bevestigde, niet-no-show boekingen. */
export function buildBookingsCsv(rows: CsvBookingRow[]): string {
  const header = ["Datum", "Tijd", "Klant", "Telefoon", "Dienst", "Medewerker", "Prijs (EUR)", "Status"];
  const lines = [header.map(csvEscape).join(";")];
  for (const r of rows) {
    const price = r.priceCents === null ? "" : (r.priceCents / 100).toFixed(2).replace(".", ",");
    lines.push(
      [r.date, r.time, r.customerName, r.customerPhone, r.serviceLabel, r.staffName, price, r.status]
        .map(csvEscape)
        .join(";"),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

const exportBookingsCsvRequest = z.object({
  ...authFields,
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

async function exportBookingsCsv(db: Db, rawArgs: unknown) {
  const args = exportBookingsCsvRequest.parse(rawArgs);
  if (args.from > args.to) throw new Error("De begindatum ligt na de einddatum.");
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.businessId, biz.id))
    .orderBy(asc(schema.bookings.startsAt));
  const csvRows: CsvBookingRow[] = [];
  let revenueTotalCents = 0;
  for (const b of rows) {
    const date = dateStrOf(brusselsDateOf(b.startsAt));
    if (date < args.from || date > args.to) continue;
    const status: CsvBookingRow["status"] =
      b.status === "cancelled" ? "Geannuleerd" : b.noShow ? "No-show" : "Bevestigd";
    if (status === "Bevestigd") revenueTotalCents += b.priceCents ?? 0;
    csvRows.push({
      date,
      time: hmOfMs(b.startsAt),
      customerName: b.customerName,
      customerPhone: b.customerPhone,
      serviceLabel: b.serviceLabel,
      staffName: b.staffName,
      priceCents: b.priceCents,
      status,
    });
  }
  return {
    csv: buildBookingsCsv(csvRows),
    rowCount: csvRows.length,
    revenueTotalCents,
    from: args.from,
    to: args.to,
  };
}

// --- Kortingsacties beheren -------------------------------------------------------

const listPromotionsRequest = z.object({ ...authFields });

async function listPromotions(db: Db, rawArgs: unknown) {
  const args = listPromotionsRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db
    .select()
    .from(schema.promotions)
    .where(eq(schema.promotions.businessId, biz.id))
    .orderBy(desc(schema.promotions.startDate));
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.businessId, biz.id));
  const labelById = new Map(svcRows.map((s) => [s.id, s.label]));
  return {
    promotions: rows.map((r) =>
      toPromotionOut(r, r.serviceId !== null ? labelById.get(r.serviceId) ?? null : null),
    ),
  };
}

const addPromotionRequest = z.object({
  ...authFields,
  serviceId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().max(60).optional(),
  percent: z.number().int().min(1).max(90),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

async function addPromotion(db: Db, rawArgs: unknown) {
  const args = addPromotionRequest.parse(rawArgs);
  if (args.startDate > args.endDate) throw new Error("De begindatum ligt na de einddatum.");
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  let serviceLabel: string | null = null;
  if (args.serviceId !== undefined && args.serviceId !== null) {
    const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
    const svc = svcRows[0];
    if (!svc || svc.businessId !== biz.id) throw new Error("Onbekende dienst bij deze zaak.");
    serviceLabel = svc.label;
  }
  const inserted = await db
    .insert(schema.promotions)
    .values({
      businessId: biz.id,
      serviceId: args.serviceId ?? null,
      title: args.title ?? "",
      percent: args.percent,
      weekday: args.weekday ?? null,
      startDate: args.startDate,
      endDate: args.endDate,
      createdAt: Date.now(),
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Actie opslaan is niet gelukt. Probeer het opnieuw.");
  return { promotion: toPromotionOut(row, serviceLabel) };
}

const removePromotionRequest = z.object({ ...authFields, promotionId: z.number().int().positive() });

async function removePromotion(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removePromotionRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  await db
    .delete(schema.promotions)
    .where(and(eq(schema.promotions.id, args.promotionId), eq(schema.promotions.businessId, biz.id)));
  return { ok: true as const };
}

// --- Bedrijfsfoto's beheren ---------------------------------------------------------

const addBusinessPhotoRequest = z.object({
  ...authFields,
  dataUri: z.string().min(1).max(MAX_PHOTO_DATA_URI_LENGTH + 100),
});

async function addBusinessPhoto(db: Db, rawArgs: unknown) {
  const args = addBusinessPhotoRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const problem = validatePhotoDataUri(args.dataUri);
  if (problem) throw new Error(problem);
  const existing = await db
    .select()
    .from(schema.businessPhotos)
    .where(eq(schema.businessPhotos.businessId, biz.id));
  if (existing.length >= MAX_PHOTOS_PER_BUSINESS) {
    throw new Error(
      `Een zaak kan maximaal ${MAX_PHOTOS_PER_BUSINESS} foto's hebben. Verwijder eerst een foto.`,
    );
  }
  const inserted = await db
    .insert(schema.businessPhotos)
    .values({ businessId: biz.id, dataUri: args.dataUri, createdAt: Date.now() })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Foto opslaan is niet gelukt. Probeer het opnieuw.");
  return { photo: { id: row.id, dataUri: row.dataUri, createdAtMs: row.createdAt } };
}

const removeBusinessPhotoRequest = z.object({ ...authFields, photoId: z.number().int().positive() });

async function removeBusinessPhoto(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeBusinessPhotoRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  await db
    .delete(schema.businessPhotos)
    .where(and(eq(schema.businessPhotos.id, args.photoId), eq(schema.businessPhotos.businessId, biz.id)));
  return { ok: true as const };
}

// --- Reacties op reviews ------------------------------------------------------------

const addReviewReplyRequest = z.object({
  ...authFields,
  reviewId: z.number().int().positive(),
  text: z.string().trim().min(1).max(500),
});

async function addReviewReply(db: Db, rawArgs: unknown) {
  const args = addReviewReplyRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const reviewRows = await db.select().from(schema.reviews).where(eq(schema.reviews.id, args.reviewId));
  const review = reviewRows[0];
  if (!review || review.businessId !== biz.id) {
    throw new Error("Beoordeling niet gevonden bij deze zaak.");
  }
  const nowMs = Date.now();
  // Eén reactie per review; opnieuw opslaan bewerkt de bestaande reactie.
  const existing = await db
    .select()
    .from(schema.reviewReplies)
    .where(eq(schema.reviewReplies.reviewId, args.reviewId));
  if (existing.length > 0) {
    const updated = await db
      .update(schema.reviewReplies)
      .set({ text: args.text, updatedAt: nowMs })
      .where(eq(schema.reviewReplies.reviewId, args.reviewId))
      .returning();
    const row = updated[0];
    if (!row) throw new Error("Reactie opslaan is niet gelukt. Probeer het opnieuw.");
    return { reply: toReplyOut(row) };
  }
  const inserted = await db
    .insert(schema.reviewReplies)
    .values({ reviewId: args.reviewId, businessId: biz.id, text: args.text, createdAt: nowMs, updatedAt: nowMs })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Reactie opslaan is niet gelukt. Probeer het opnieuw.");
  return { reply: toReplyOut(row) };
}

const removeReviewReplyRequest = z.object({ ...authFields, reviewId: z.number().int().positive() });

async function removeReviewReply(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeReviewReplyRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  await db
    .delete(schema.reviewReplies)
    .where(
      and(
        eq(schema.reviewReplies.reviewId, args.reviewId),
        eq(schema.reviewReplies.businessId, biz.id),
      ),
    );
  return { ok: true as const };
}

// --- Batch 6: pakketten, boeken voor een ander, drukte-indicator, --------
// --- omzet per medewerker, meerdere vestigingen -------------------------

/** Drukte-indicator (pure): aandeel van de openingscapaciteit van
 *  vandaag dat al bezet is. Onder 1/3 = rustig, onder 2/3 = normaal,
 *  daarboven = druk. Dicht vandaag of geen capaciteit = gesloten. */
export type BusyLevel = "rustig" | "normaal" | "druk" | "gesloten";

export function computeBusyLevel(
  bookedMin: number,
  capacityMin: number,
  openToday: boolean,
): { level: BusyLevel; percent: number } {
  if (!openToday || capacityMin <= 0) return { level: "gesloten", percent: 0 };
  const percent = Math.min(1, bookedMin / capacityMin);
  if (percent < 1 / 3) return { level: "rustig", percent };
  if (percent < 2 / 3) return { level: "normaal", percent };
  return { level: "druk", percent };
}

/** Hoe druk is het nu bij deze zaak: momentopname van vandaag, geen
 *  voorspelling. Capaciteit = openingsminuten (min pauzes) × stoelen of
 *  medewerkers (het grootste van de twee). Vandaag dicht door een
 *  feestdag (als de zaak feestdagen sluit) of een sluitingsdag geeft
 *  "gesloten". Bezet = bevestigde boekingen van vandaag (ook no-shows:
 *  het slot was wel degelijk bezet). */
async function busyLevelFor(
  db: Db,
  biz: BusinessRow,
  nowMs: number,
): Promise<{ level: BusyLevel; percent: number; bookedMin: number; capacityMin: number; openToday: boolean }> {
  const todayStr = dateStrOf(brusselsDateOf(nowMs));
  const wd = weekdayOf(todayStr);
  const hourRows = await db.select().from(schema.openingHours).where(eq(schema.openingHours.businessId, biz.id));
  let openMin = 0;
  for (const h of hourRows) {
    if (h.weekday !== wd) continue;
    let mins = h.closeMin - h.openMin;
    if (h.breakStartMin !== null && h.breakEndMin !== null) mins -= h.breakEndMin - h.breakStartMin;
    openMin += mins;
  }
  let openToday = openMin > 0;
  if (openToday && biz.holidaysClosed) {
    const year = brusselsDateOf(nowMs).y;
    if (belgianHolidays(year).some((h) => h.date === todayStr)) openToday = false;
  }
  if (openToday) {
    const closures = await db
      .select()
      .from(schema.businessClosures)
      .where(eq(schema.businessClosures.businessId, biz.id));
    if (closures.some((c) => c.startDate <= todayStr && c.endDate >= todayStr)) openToday = false;
  }
  const bookingRows = await db
    .select()
    .from(schema.bookings)
    .where(and(eq(schema.bookings.businessId, biz.id), eq(schema.bookings.status, "confirmed")));
  let bookedMin = 0;
  for (const b of bookingRows) {
    if (dateStrOf(brusselsDateOf(b.startsAt)) === todayStr) bookedMin += b.durationMin;
  }
  const staffRows = await db
    .select()
    .from(schema.staff)
    .where(and(eq(schema.staff.businessId, biz.id), eq(schema.staff.active, true)));
  const capacityMin = openMin * Math.max(biz.seats, staffRows.length);
  const { level, percent } = computeBusyLevel(bookedMin, capacityMin, openToday);
  return { level, percent, bookedMin, capacityMin, openToday };
}

const getBusyLevelRequest = z.object({ businessId: z.number().int().positive() });

async function getBusyLevel(db: Db, rawArgs: unknown) {
  const args = getBusyLevelRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  return busyLevelFor(db, biz, Date.now());
}

// --- Pakketten ---------------------------------------------------------------

const packageOut = z.object({
  id: z.number(),
  businessId: z.number(),
  label: z.string(),
  priceCents: z.number().nullable(),
  durationMin: z.number(),
  services: z.array(
    z.object({ id: z.number(), label: z.string(), durationMin: z.number(), priceCents: z.number().nullable() }),
  ),
  active: z.boolean(),
  createdAtMs: z.number(),
});

function toPackageOut(row: PackageRow, services: ServiceRow[]): z.infer<typeof packageOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    label: row.label,
    priceCents: row.priceCents,
    durationMin: row.durationMin,
    services: services.map((s) => ({
      id: s.id,
      label: s.label,
      durationMin: s.durationMin,
      priceCents: s.priceCents,
    })),
    active: row.active,
    createdAtMs: row.createdAt,
  };
}

const listPackagesRequest = z.object({ businessId: z.number().int().positive() });

async function listPackages(db: Db, rawArgs: unknown) {
  const args = listPackagesRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  const packageRows = await db
    .select()
    .from(schema.packages)
    .where(eq(schema.packages.businessId, biz.id))
    .orderBy(asc(schema.packages.createdAt));
  const links =
    packageRows.length > 0
      ? await db
          .select()
          .from(schema.packageServices)
          .where(inArray(schema.packageServices.packageId, packageRows.map((p) => p.id)))
      : [];
  const svcRows =
    links.length > 0
      ? await db.select().from(schema.services).where(inArray(schema.services.id, links.map((l) => l.serviceId)))
      : [];
  return {
    packages: packageRows.map((p) =>
      toPackageOut(
        p,
        svcRows.filter((s) => links.some((l) => l.packageId === p.id && l.serviceId === s.id)),
      ),
    ),
  };
}

const addPackageRequest = z.object({
  ...authFields,
  label: z.string().trim().min(2).max(80),
  priceCents: z.number().int().min(0).max(100000).nullable(),
  /** Eigen duur in minuten; leeg = som van de diensten. */
  durationMin: z.number().int().min(15).max(480).optional(),
  serviceIds: z.array(z.number().int().positive()).min(2).max(10),
});

async function addPackage(db: Db, rawArgs: unknown) {
  const args = addPackageRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const services = await validatePackageServices(db, biz.id, args.serviceIds);
  const staffData = await loadStaffData(db, [biz.id]);
  const eligible = packageEligibleStaffIds(services, staffData);
  if (eligible !== null && eligible.length === 0) {
    throw new Error("Geen medewerker voert alle diensten van dit pakket uit. Kies andere diensten.");
  }
  const durationMin = args.durationMin ?? services.reduce((sum, s) => sum + s.durationMin, 0);
  const inserted = await db
    .insert(schema.packages)
    .values({ businessId: biz.id, label: args.label, priceCents: args.priceCents, durationMin, active: true })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Pakket toevoegen is niet gelukt.");
  for (const s of services) {
    await db.insert(schema.packageServices).values({ packageId: row.id, serviceId: s.id });
  }
  return { package: toPackageOut(row, services) };
}

const updatePackageRequest = z.object({
  ...authFields,
  packageId: z.number().int().positive(),
  label: z.string().trim().min(2).max(80).optional(),
  priceCents: z.number().int().min(0).max(100000).nullable().optional(),
  durationMin: z.number().int().min(15).max(480).optional(),
  active: z.boolean().optional(),
  serviceIds: z.array(z.number().int().positive()).min(2).max(10).optional(),
});

async function updatePackage(db: Db, rawArgs: unknown) {
  const args = updatePackageRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const pkgRows = await db.select().from(schema.packages).where(eq(schema.packages.id, args.packageId));
  const pkg = pkgRows[0];
  if (!pkg || pkg.businessId !== biz.id) throw new Error("Pakket niet gevonden in jouw zaak.");
  let services: ServiceRow[] | null = null;
  if (args.serviceIds !== undefined) {
    services = await validatePackageServices(db, biz.id, args.serviceIds);
    const staffData = await loadStaffData(db, [biz.id]);
    const eligible = packageEligibleStaffIds(services, staffData);
    if (eligible !== null && eligible.length === 0) {
      throw new Error("Geen medewerker voert alle diensten van dit pakket uit. Kies andere diensten.");
    }
    await db.delete(schema.packageServices).where(eq(schema.packageServices.packageId, pkg.id));
    for (const s of services) {
      await db.insert(schema.packageServices).values({ packageId: pkg.id, serviceId: s.id });
    }
  }
  const updated = await db
    .update(schema.packages)
    .set({
      label: args.label ?? pkg.label,
      priceCents: args.priceCents !== undefined ? args.priceCents : pkg.priceCents,
      durationMin:
        args.durationMin ?? (services ? services.reduce((sum, s) => sum + s.durationMin, 0) : pkg.durationMin),
      active: args.active ?? pkg.active,
    })
    .where(eq(schema.packages.id, pkg.id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error("Pakket aanpassen is niet gelukt.");
  const finalServices =
    services ?? (await loadPackage(db, biz.id, pkg.id, true)).services;
  return { package: toPackageOut(row, finalServices) };
}

const deletePackageRequest = z.object({ ...authFields, packageId: z.number().int().positive() });

async function deletePackage(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = deletePackageRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const pkgRows = await db.select().from(schema.packages).where(eq(schema.packages.id, args.packageId));
  const pkg = pkgRows[0];
  if (!pkg || pkg.businessId !== biz.id) throw new Error("Pakket niet gevonden in jouw zaak.");
  const bookingRows = await db
    .select({ id: schema.bookings.id })
    .from(schema.bookings)
    .where(eq(schema.bookings.packageId, pkg.id))
    .limit(1);
  if (bookingRows.length > 0) {
    throw new Error(
      "Dit pakket heeft nog boekingen. Schakel het pakket uit in plaats van te verwijderen, zodat bestaande boekingen blijven werken.",
    );
  }
  await db.delete(schema.packageServices).where(eq(schema.packageServices.packageId, pkg.id));
  await db.delete(schema.packages).where(eq(schema.packages.id, pkg.id));
  return { ok: true as const };
}

// --- Omzet per medewerker ----------------------------------------------------

export interface RevenueByStaffRow {
  staffId: number | null;
  staffName: string;
  revenueCents: number;
  bookingCount: number;
}

/** Omzet per medewerker in een periode (datumstrings "YYYY-MM-DD",
 *  inclusief beide grenzen). Alleen bevestigde, niet-no-show boekingen
 *  tellen mee (zoals bij de CSV-export). Elke medewerker staat in de
 *  lijst, ook zonder boekingen (0). Boekingen zonder medewerker staan
 *  onder "Niet toegewezen" (alleen als er zulke boekingen zijn).
 *  Gesorteerd op omzet, hoogste eerst. */
export function computeRevenueByStaff(
  bookings: {
    startsAt: number;
    status: string;
    noShow: boolean;
    priceCents: number | null;
    staffId: number | null;
    staffName: string;
  }[],
  staff: { id: number; name: string }[],
  startDate: string,
  endDate: string,
): RevenueByStaffRow[] {
  const map = new Map<number | null, RevenueByStaffRow>();
  for (const s of staff) {
    map.set(s.id, { staffId: s.id, staffName: s.name, revenueCents: 0, bookingCount: 0 });
  }
  map.set(null, { staffId: null, staffName: "Niet toegewezen", revenueCents: 0, bookingCount: 0 });
  for (const b of bookings) {
    if (b.status !== "confirmed" || b.noShow) continue;
    const d = dateStrOf(brusselsDateOf(b.startsAt));
    if (d < startDate || d > endDate) continue;
    let row = map.get(b.staffId);
    if (!row) {
      // Een boeking met een medewerker die intussen verdwenen is:
      // toon hem onder de naam uit de boeking.
      row = {
        staffId: b.staffId,
        staffName: b.staffName || "Onbekende medewerker",
        revenueCents: 0,
        bookingCount: 0,
      };
      map.set(b.staffId, row);
    }
    row.revenueCents += b.priceCents ?? 0;
    row.bookingCount += 1;
  }
  // "Niet toegewezen" alleen tonen als er zulke boekingen zijn.
  return [...map.values()]
    .filter((r) => r.staffId !== null || r.bookingCount > 0)
    .sort(
      (a, b) =>
        b.revenueCents - a.revenueCents ||
        b.bookingCount - a.bookingCount ||
        a.staffName.localeCompare(b.staffName, "nl"),
    );
}

// --- Meerdere vestigingen ----------------------------------------------------

/** Ontwerpkeuzes (batch 6): een vestiging is een gewone zaak-rij met
 *  parent_business_id naar de hoofdvestiging. Vestigingen delen het
 *  e-mailadres en de toegangscode van de hoofdvestiging (de code-hash
 *  wordt berekend met de slug van de hoofdvestiging, zie
 *  authBusiness), zodat de zaak met één login alles beheert. Diensten,
 *  openingstijden en medewerkers zijn per vestiging: bij het aanmaken
 *  worden diensten en openingstijden van de hoofdvestiging
 *  meegekopieerd als startpunt (de zaak past ze daarna per vestiging
 *  aan); medewerkers worden niet meegekopieerd — die zijn per
 *  vestiging. Klanten kiezen de vestiging bij het boeken en in de
 *  finder; elke vestiging is daar een eigen zaak. */
const branchOut = z.object({
  id: z.number(),
  slug: z.string(),
  name: z.string(),
  address: z.string(),
  city: z.string(),
  postcode: z.string().nullable(),
  status: z.enum(["actief", "gepauzeerd"]),
  parentBusinessId: z.number().nullable(),
});

function toBranchOut(row: BusinessRow): z.infer<typeof branchOut> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    address: row.address,
    city: row.city,
    postcode: row.postcode,
    status: row.status,
    parentBusinessId: row.parentBusinessId,
  };
}

/** Hoofdvestiging van een zaak: de zaak zelf, of haar parent. */
async function rootBusiness(db: Db, biz: BusinessRow): Promise<BusinessRow> {
  return biz.parentBusinessId === null ? biz : await requireBusiness(db, biz.parentBusinessId);
}

const addBranchRequest = z.object({
  ...authFields,
  name: z.string().trim().min(2).max(80),
  address: z.string().trim().min(4).max(120),
  city: z.string().trim().min(2).max(80),
  postcode: z.string().trim().max(10).optional(),
});

async function addBranch(db: Db, rawArgs: unknown) {
  const args = addBranchRequest.parse(rawArgs);
  const parent = await authBusiness(db, args.businessId, args.accessCode);
  if (parent.parentBusinessId !== null) {
    throw new Error("Voeg een vestiging toe vanuit de hoofdvestiging, niet vanuit een andere vestiging.");
  }
  const nowMs = Date.now();
  let slug = slugify(`${args.name} ${args.city}`);
  const clash = await db.select().from(schema.businesses).where(eq(schema.businesses.slug, slug));
  if (clash.length > 0) slug = `${slug}-${Math.floor(nowMs / 1000) % 100000}`;
  const inserted = await db
    .insert(schema.businesses)
    .values({
      slug,
      name: args.name,
      category: parent.category,
      address: args.address,
      blurb: parent.blurb,
      contactName: parent.contactName,
      email: parent.email,
      phone: parent.phone,
      seats: parent.seats,
      maxPartySize: parent.maxPartySize,
      city: args.city,
      postcode: args.postcode ?? null,
      cancelHours: parent.cancelHours,
      bufferMin: parent.bufferMin,
      accentColor: parent.accentColor,
      logoDataUri: parent.logoDataUri,
      holidaysClosed: parent.holidaysClosed,
      parentBusinessId: parent.id,
      // De vestiging deelt de toegangscode van de hoofdvestiging: de
      // hash wordt berekend met de slug van de hoofdvestiging (zie
      // authBusiness), zodat dezelfde code overal werkt.
      accessCodeHash: hashAccessCode(parent.slug, args.accessCode),
      trialEndsAt: parent.trialEndsAt,
    })
    .returning();
  const branch = inserted[0];
  if (!branch) throw new Error("Vestiging toevoegen is niet gelukt.");
  // Openingstijden en diensten van de hoofdvestiging als startpunt;
  // de zaak past ze daarna per vestiging aan. Medewerkers worden
  // niet meegekopieerd: die zijn per vestiging.
  const hourRows = await db.select().from(schema.openingHours).where(eq(schema.openingHours.businessId, parent.id));
  for (const h of hourRows) {
    await db.insert(schema.openingHours).values({
      businessId: branch.id,
      weekday: h.weekday,
      openMin: h.openMin,
      closeMin: h.closeMin,
      breakStartMin: h.breakStartMin,
      breakEndMin: h.breakEndMin,
    });
  }
  const serviceRows = await db
    .select()
    .from(schema.services)
    .where(and(eq(schema.services.businessId, parent.id), eq(schema.services.active, true)));
  for (const s of serviceRows) {
    await db.insert(schema.services).values({
      businessId: branch.id,
      templateId: s.templateId,
      label: s.label,
      durationMin: s.durationMin,
      priceCents: s.priceCents,
      bufferMin: s.bufferMin,
    });
  }
  return { branch: toBranchOut(branch) };
}

const listBranchesRequest = z.object({ ...authFields });

async function listBranches(db: Db, rawArgs: unknown) {
  const args = listBranchesRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const root = await rootBusiness(db, biz);
  const rows = await db
    .select()
    .from(schema.businesses)
    .where(eq(schema.businesses.parentBusinessId, root.id))
    .orderBy(asc(schema.businesses.name));
  return { business: toBranchOut(root), branches: rows.map(toBranchOut) };
}

const removeBranchRequest = z.object({ ...authFields, branchId: z.number().int().positive() });

async function removeBranch(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = removeBranchRequest.parse(rawArgs);
  const parent = await authBusiness(db, args.businessId, args.accessCode);
  if (parent.parentBusinessId !== null) {
    throw new Error("Verwijder een vestiging vanuit de hoofdvestiging.");
  }
  const branch = await requireBusiness(db, args.branchId);
  if (branch.parentBusinessId !== parent.id) throw new Error("Deze vestiging hoort niet bij jouw zaak.");
  const bookingRows = await db
    .select({ id: schema.bookings.id })
    .from(schema.bookings)
    .where(eq(schema.bookings.businessId, branch.id))
    .limit(1);
  if (bookingRows.length > 0) {
    throw new Error(
      "Deze vestiging heeft nog boekingen. Zet haar op gepauzeerd in plaats van te verwijderen.",
    );
  }
  // Geen boekingen: verwijder de vestiging met al haar eigen gegevens.
  const staffRows = await db.select({ id: schema.staff.id }).from(schema.staff).where(eq(schema.staff.businessId, branch.id));
  const staffIds = staffRows.map((s) => s.id);
  if (staffIds.length > 0) {
    await db.delete(schema.serviceStaff).where(inArray(schema.serviceStaff.staffId, staffIds));
    await db.delete(schema.staffBlocks).where(inArray(schema.staffBlocks.staffId, staffIds));
    await db.delete(schema.staffVacations).where(inArray(schema.staffVacations.staffId, staffIds));
  }
  const packageRows = await db.select({ id: schema.packages.id }).from(schema.packages).where(eq(schema.packages.businessId, branch.id));
  const packageIds = packageRows.map((p) => p.id);
  if (packageIds.length > 0) {
    await db.delete(schema.packageServices).where(inArray(schema.packageServices.packageId, packageIds));
  }
  await db.delete(schema.packages).where(eq(schema.packages.businessId, branch.id));
  await db.delete(schema.services).where(eq(schema.services.businessId, branch.id));
  await db.delete(schema.staff).where(eq(schema.staff.businessId, branch.id));
  await db.delete(schema.openingHours).where(eq(schema.openingHours.businessId, branch.id));
  await db.delete(schema.blockedPeriods).where(eq(schema.blockedPeriods.businessId, branch.id));
  await db.delete(schema.businessClosures).where(eq(schema.businessClosures.businessId, branch.id));
  await db.delete(schema.promotions).where(eq(schema.promotions.businessId, branch.id));
  await db.delete(schema.businessPhotos).where(eq(schema.businessPhotos.businessId, branch.id));
  await db.delete(schema.waitlist).where(eq(schema.waitlist.businessId, branch.id));
  await db.delete(schema.recurringBookings).where(eq(schema.recurringBookings.businessId, branch.id));
  await db.delete(schema.customers).where(eq(schema.customers.businessId, branch.id));
  await db.delete(schema.businesses).where(eq(schema.businesses.id, branch.id));
  return { ok: true as const };
}

export const Actions = {
  getCatalog,
  findEarliest,
  listBusinesses,
  getBusiness,
  getBusinessBySlug,
  getSlots,
  bookEarliest,
  bookSlot,
  rebookBooking,
  myBookings,
  getBookingByRef,
  cancelMyBooking,
  rescheduleBooking,
  getTodayFree,
  listQuietCustomers,
  createRecurringBooking,
  listRecurringBookings,
  stopRecurringBooking,
  addWaitlistEntry,
  listWaitlist,
  removeWaitlistEntry,
  addReview,
  listReviews,
  aiChat,
  registerBusiness,
  loginBusiness,
  getBusinessDashboard,
  updateBusinessProfile,
  updateOpeningHours,
  addService,
  updateService,
  deleteService,
  addBlockedPeriod,
  removeBlockedPeriod,
  addBusinessClosure,
  removeBusinessClosure,
  cancelBusinessBooking,
  addStaff,
  updateStaff,
  deleteStaff,
  addStaffBlock,
  removeStaffBlock,
  addStaffVacation,
  removeStaffVacation,
  getCustomers,
  updateCustomerNote,
  markNoShow,
  setBookingNote,
  setCustomerNoShowFlag,
  getStats,
  exportBookingsCsv,
  listPromotions,
  addPromotion,
  removePromotion,
  addBusinessPhoto,
  removeBusinessPhoto,
  addReviewReply,
  removeReviewReply,
  getBusyLevel,
  listPackages,
  addPackage,
  updatePackage,
  deletePackage,
  addBranch,
  listBranches,
  removeBranch,
};

export type Actions = typeof Actions;
