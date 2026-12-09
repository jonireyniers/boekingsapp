// Standalone port of the Boekingsapp server actions (Muse Spaces).
// Same zod validation, same Dutch error messages and same response shapes
// as the source. Differences vs. the source:
// - No @hatch/space-sdk: each action is a plain async handler `handler(db, args)`
//   where `db` is the Drizzle pg instance from ./db.ts.
// - `ctx.invalidateQueries()` is dropped (REST has no query cache).
// - Timestamps are BIGINT epoch milliseconds (plain numbers, no Date).
// - aiChat has no LLM: it uses only the deterministic keyword extraction
//   that was already the fallback in the source (same questions, quick
//   replies and proposal).
import { z } from "zod";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import * as schema from "./schema.js";
import {
  CATEGORIES,
  HORIZON_DAYS,
  addDays,
  brusselsDateOf,
  closureToBlockedSpan,
  dateStrOf,
  firstFreeSlot,
  getTemplate,
  hmOf,
  nlDateLabel,
  nlDateTimeLabel,
  parseHm,
  sha256Hex,
  slotsFor,
  type BizData,
  type BlockedSpan,
  type BookingSpan,
  type CategoryId,
  type StaffMember,
  type TimeWindow,
  weekdayOf,
} from "./engine.js";
import type { Db } from "./db.js";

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
async function authBusiness(db: Db, businessId: number, accessCode: string): Promise<BusinessRow> {
  const biz = await requireBusiness(db, businessId);
  if (hashAccessCode(biz.slug, accessCode) !== biz.accessCodeHash) {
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
  city: z.string(),
  postcode: z.string().nullable(),
  cancelHours: z.number(),
  bufferMin: z.number(),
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
    city: row.city,
    postcode: row.postcode,
    cancelHours: row.cancelHours,
    bufferMin: row.bufferMin,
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

async function insertBooking(
  db: Db,
  biz: BusinessRow,
  service: ServiceRow,
  startsAtMs: number,
  customerName: string,
  customerPhone: string,
  staff?: { id: number; name: string } | null,
): Promise<z.infer<typeof bookingOut>> {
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
          serviceId: service.id,
          serviceLabel: service.label,
          startsAt: startsAtMs,
          durationMin: service.durationMin,
          priceCents: service.priceCents,
          customerName,
          customerPhone: normalizePhone(customerPhone),
          referenceCode: generateReferenceCode(),
          staffId: staff?.id ?? null,
          staffName: staff?.name ?? "",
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
 *  venster valt. */
async function findEarliestCandidate(
  db: Db,
  catId: CategoryId,
  templateId: string,
  nowMs: number,
  onlyDateStr?: string,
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
  const availability = await loadAvailability(db, bizRows.map((b) => b.id), nowMs);
  const staffData = await loadStaffData(db, bizRows.map((b) => b.id));
  let best: Candidate | null = null;
  for (const service of services) {
    const avail = availability.get(service.businessId);
    if (!avail) continue;
    const linkedIds = staffData.serviceStaffIds.get(service.id) ?? [];
    if (staffId !== undefined && linkedIds.length > 0 && !linkedIds.includes(staffId)) continue;
    const data = bizDataForService(avail, service, staffData);
    const slot = firstFreeSlot(
      data,
      service.durationMin,
      avail.bookings,
      avail.blocked,
      nowMs,
      onlyDateStr,
      staffId,
      timeWindow,
    );
    if (slot && (!best || slot.startsAtMs < best.slotMs)) {
      best = { avail, service, slotMs: slot.startsAtMs, staffId: slot.staffId, staffName: slot.staffName };
    }
  }
  return best;
}

// --- AI-assistent (deterministisch, zonder LLM) --------------------------------
// De Spaces-versie riep een model aan via de SDK en viel bij een fout terug op
// keywordExtract. De standalone-versie gebruikt uitsluitend die
// deterministische extractie: zelfde vragen, quick replies en voorstel.

const timingPref = z.enum(["asap", "today", "tomorrow", "this_week"]);
type TimingPref = z.infer<typeof timingPref>;

interface AiState {
  category: CategoryId | null;
  templateId: string | null;
  timing: TimingPref | null;
  name: string | null;
  /** Tijdvenster in minuten vanaf middernacht (null = geen grens): bv. "na
   *  16 uur" -> afterMin 960. Blijft bewaard over beurten heen. */
  afterMin: number | null;
  beforeMin: number | null;
  /** Beheer-intent: een bestaande boeking annuleren of verzetten. */
  manage: "cancel" | "reschedule" | null;
  /** Referentiecode van de te beheren boeking (door de gebruiker opgegeven). */
  refCode: string | null;
  /** Telefoonnummer van de te beheren boeking (als er geen code is). */
  managePhone: string | null;
  /** Doel van een verzetting (dag en/of tijdvenster), bewaard over beurten
   *  heen: de gebruiker geeft het doel vaak in een andere beurt dan de
   *  referentiecode. Een nieuw doel overschrijft alleen de velden die het
   *  zelf noemt (bv. een nieuwe dag behoudt het oude uur). */
  manageTarget: {
    onlyDateStr: string | null;
    afterMin: number | null;
    beforeMin: number | null;
  } | null;
  /** Voorgesteld nieuw tijdstip voor verzetten, wacht op "ja" van de gebruiker. */
  pendingReschedule: {
    bookingId: number;
    startsAtMs: number;
    businessName: string;
    serviceLabel: string;
  } | null;
}

/** Lege chat-status, bv. na een voltooide annulering of verzetting. */
const freshAiState: AiState = {
  category: null,
  templateId: null,
  timing: null,
  name: null,
  afterMin: null,
  beforeMin: null,
  manage: null,
  refCode: null,
  managePhone: null,
  manageTarget: null,
  pendingReschedule: null,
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
  else if (t === "deze week") next.timing = "this_week";
  return next;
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

/** Herkent een beheer-intent in een gebruikersbericht: annuleren of verzetten. */
export function detectManageIntent(text: string): "cancel" | "reschedule" | null {
  const lower = text.toLowerCase();
  if (/\b(annuleer\w*|afzeggen|cancel\w*)\b/.test(lower)) return "cancel";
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

/** Doel van een verzetting uit één bericht: een datum ("vandaag", "morgen"
 *  of een weekdag — de eerstvolgende dag met die weekdag) en/of een
 *  tijdvenster via parseTimeWindow. Alleen dit bericht telt, zodat een
 *  oude dag uit een eerdere beurt het nieuwe doel niet kan overschrijven. */
export function targetFromText(
  text: string,
  nowMs: number,
): { onlyDateStr?: string; afterMin: number | null; beforeMin: number | null } {
  const lower = text.toLowerCase();
  const today = dateStrOf(brusselsDateOf(nowMs));
  let onlyDateStr: string | undefined;
  if (/vandaag/.test(lower)) onlyDateStr = today;
  else if (/morgen/.test(lower)) onlyDateStr = addDays(today, 1);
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
  // "morgen 16 uur" / "vrijdag 10:00": een kaal uur direct achter een dag,
  // zonder "om" ervoor — ook dat is een tijdstip, geen duur.
  if (afterMin === null && beforeMin === null) {
    const dayHour = lower.match(
      new RegExp(
        `\\b(?:vandaag|morgen|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)\\s+(?:om\\s+)?${HOUR_PART}\\s*(?:uur|u\\b)?`,
      ),
    );
    if (dayHour) {
      const m = hourToMin(dayHour[1], dayHour[2], dayHour[3]);
      if (m !== null) afterMin = m;
    }
  }
  return { onlyDateStr, afterMin, beforeMin };
}

function keywordExtract(
  messages: { role: "user" | "assistant"; content: string }[],
  base: AiState,
): AiState {
  const next: AiState = { ...base };
  const userText = messages
    .filter((m) => m.role === "user")
    .map((m) => m.content)
    .join("\n");
  const lower = userText.toLowerCase();
  if (!next.category) {
    if (/kapper|haar|knip|baard/.test(lower)) next.category = "kapper";
    else if (/restaurant|eten|tafel|diner|lunch|brasserie/.test(lower)) next.category = "restaurant";
    else if (/schoonheid|massage|manicure|pedicure|gelaat|nagel/.test(lower)) next.category = "schoonheid";
  }
  if (next.category && !next.templateId) {
    const kw: Record<string, [RegExp, string][]> = {
      kapper: [
        [/kleuren|kleur/, "kleuren-knippen"],
        [/baard/, "baard"],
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
        [/gelaat|gezicht/, "gelaat"],
        [/massage/, "massage"],
        [/manicure|nagel/, "manicure"],
        [/pedicure|voet/, "pedicure"],
        [/wenkbrauw|wimper/, "wenkbrauwen"],
      ],
    };
    for (const [re, id] of kw[next.category] ?? []) {
      if (re.test(lower)) {
        next.templateId = id;
        break;
      }
    }
  }
  if (!next.timing) {
    if (/zo snel mogelijk|zo vlug mogelijk|snel|eerste vrije/.test(lower)) next.timing = "asap";
    else if (/vandaag/.test(lower)) next.timing = "today";
    else if (/morgen/.test(lower)) next.timing = "tomorrow";
    else if (/deze week/.test(lower)) next.timing = "this_week";
  }
  if (!next.name) {
    const m = userText.match(/(?:mijn naam is|ik heet|naam is)\s+([A-ZÀ-Ÿ][a-zà-ÿ]+(?:\s+[A-ZÀ-Ÿ][a-zà-ÿ]+)?)/);
    if (m?.[1]) next.name = m[1];
  }
  // Tijdvenster uit het laatste gebruikersbericht ("na 16 uur", "voor 12
  // uur", "'s avonds", ...). Staat er een grens in, dan vervangt die het
  // hele venster — zo kan de gebruiker het ook nog bijstellen. Staat er
  // geen grens in (bv. alleen een behandelingskeuze), dan blijft het
  // venster uit de eerdere beurten bewaard.
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (lastUser) {
    const win = parseTimeWindow(lastUser.content);
    if (win.afterMin !== null || win.beforeMin !== null) {
      next.afterMin = win.afterMin;
      next.beforeMin = win.beforeMin;
    }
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
  if (!state.timing) return ["Zo snel mogelijk", "Vandaag", "Morgen", "Deze week"];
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
    const t = lastUserText.trim().toLowerCase().replace(/[.!?]+$/, "");
    const pending = state.pendingReschedule;
    if (/^(ja|jawel|doe maar|bevestig(en)?|ok[ée]?|graag)\b/.test(t)) {
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, pending.bookingId));
      const booking = rows[0];
      if (!booking || booking.status !== "confirmed") {
        return {
          message: "Die boeking bestaat niet meer of is al geannuleerd.",
          quickReplies: [],
          state: freshAiState,
        };
      }
      const { biz, service } = await bookingService(db, booking);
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
      const data = avail ? bizDataForService(avail, service, staffData) : null;
      const slot =
        data && avail
          ? slotsFor(
              data,
              service.durationMin,
              dateStr,
              avail.bookings.filter((b) => b.id !== booking.id),
              avail.blocked,
              nowMs,
              booking.staffId ?? undefined,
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
      const staff =
        booking.staffId !== null
          ? { id: booking.staffId, name: booking.staffName }
          : slot.staffId !== null
            ? { id: slot.staffId, name: slot.staffName ?? "" }
            : null;
      await moveBooking(db, booking, pending.startsAtMs, staff);
      return {
        message: `Gelukt — je afspraak bij ${biz.name} staat nu op ${nlDateTimeLabel(pending.startsAtMs)} (${service.label.toLowerCase()}). Je referentiecode blijft ${booking.referenceCode ?? "dezelfde"}.`,
        quickReplies: [],
        state: freshAiState,
      };
    }
    if (/^(nee|neen|niet|liever niet)\b/.test(t)) {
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
  if (targetNow.onlyDateStr !== undefined || targetNow.afterMin !== null || targetNow.beforeMin !== null) {
    state = {
      ...state,
      manageTarget: {
        onlyDateStr: targetNow.onlyDateStr ?? state.manageTarget?.onlyDateStr ?? null,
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
  const { biz, service } = await bookingService(db, booking);
  try {
    checkMoveAllowed(biz, booking);
  } catch (err) {
    return {
      message: err instanceof Error ? err.message : "Verzetten is niet gelukt.",
      quickReplies: [],
      state: freshAiState,
    };
  }
  const target = state.manageTarget ?? { onlyDateStr: null, afterMin: null, beforeMin: null };
  const onlyDateStr = target.onlyDateStr ?? undefined;
  const afterMin = target.afterMin;
  const beforeMin = target.beforeMin;
  if (!onlyDateStr && afterMin === null && beforeMin === null) {
    return {
      message:
        "Naar wanneer wil je je afspraak verzetten? Bijvoorbeeld: morgen om 16 uur, of vrijdag in de voormiddag.",
      quickReplies: [],
      state,
    };
  }
  const slot = await firstSlotForBooking(db, booking, service, nowMs, onlyDateStr, {
    afterMin,
    beforeMin,
  });
  if (!slot) {
    const whenText = onlyDateStr ? `op ${nlDateLabel(onlyDateStr)}` : "de komende twee weken";
    return {
      message: `Er is ${whenText} helaas geen vrije plek voor ${service.label.toLowerCase()}${formatTimeWindow({ afterMin, beforeMin })}. Wil je een ander moment proberen?`,
      quickReplies: [],
      state,
    };
  }
  return {
    message: `Ik heb een vrije plek gevonden: ${biz.name} op ${nlDateTimeLabel(slot.startsAtMs)} voor ${service.label.toLowerCase()}. Zal ik je boeking daarnaar verzetten? Antwoord met "ja" om te bevestigen.`,
    quickReplies: ["Ja", "Nee"],
    state: {
      ...state,
      pendingReschedule: {
        bookingId: booking.id,
        startsAtMs: slot.startsAtMs,
        businessName: biz.name,
        serviceLabel: service.label,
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
  return {
    match: best
      ? {
          businessId: best.avail.biz.id,
          businessName: best.avail.biz.name,
          businessAddress: best.avail.biz.address,
          serviceId: best.service.id,
          serviceLabel: best.service.label,
          durationMin: best.service.durationMin,
          priceCents: best.service.priceCents,
          startsAtMs: best.slotMs,
          staffId: best.staffId,
          staffName: best.staffName,
        }
      : null,
  };
}

const listBusinessesRequest = z.object({
  category: categoryId,
  templateId: z.string().min(1).max(40).optional(),
  city: z.string().trim().min(1).max(80).optional(),
  maxPriceCents: z.number().int().min(0).optional(),
  minRating: z.number().min(0).max(5).optional(),
  onlyFirstFree: z.boolean().optional(),
});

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
    };
  });
  const filtered = out.filter((b) => {
    if (args.city !== undefined && b.city !== args.city) return false;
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
  const stats = await reviewStats(db, [biz.id]);
  const stat = stats.get(biz.id) ?? { ratingAvg: null, reviewCount: 0 };
  const staff = (staffData.staffByBusiness.get(biz.id) ?? [])
    .filter((s) => s.active)
    .map(toStaffOut);
  return {
    business: { ...toBusinessOut(biz), ratingAvg: stat.ratingAvg, reviewCount: stat.reviewCount },
    services: svcRows.map((s) => toServiceOut(s, staffIdsForService(s.id, staffData))),
    staff,
    hours: hourRows.map((h) => ({
      weekday: h.weekday,
      open: hmOf(h.openMin),
      close: hmOf(h.closeMin),
      breakStart: h.breakStartMin !== null ? hmOf(h.breakStartMin) : null,
      breakEnd: h.breakEndMin !== null ? hmOf(h.breakEndMin) : null,
    })),
    reviews: reviewRows.map((r) => ({
      id: r.id,
      rating: r.rating,
      text: r.text,
      customerName: r.customerName,
      createdAtMs: r.createdAt,
    })),
  };
}

const getSlotsRequest = z.object({
  businessId: z.number().int().positive(),
  serviceId: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  staffId: z.number().int().positive().optional(),
});

async function getSlots(db: Db, rawArgs: unknown) {
  const args = getSlotsRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
  const svc = svcRows[0];
  if (!svc || svc.businessId !== biz.id || !svc.active) throw new Error("Onbekende dienst bij deze zaak.");
  const nowMs = Date.now();
  const today = dateStrOf(brusselsDateOf(nowMs));
  if (args.date < today || args.date > addDays(today, HORIZON_DAYS - 1)) {
    throw new Error("Kies een datum binnen de komende twee weken.");
  }
  const availability = await loadAvailability(db, [biz.id], nowMs);
  const avail = availability.get(biz.id);
  if (!avail) throw new Error("Zaak niet gevonden.");
  const staffData = await loadStaffData(db, [biz.id]);
  if (args.staffId !== undefined) {
    await requireStaff(db, biz.id, args.staffId);
    const linkedIds = staffData.serviceStaffIds.get(svc.id) ?? [];
    if (linkedIds.length > 0 && !linkedIds.includes(args.staffId)) {
      throw new Error("Deze medewerker voert deze dienst niet uit.");
    }
  }
  const data = bizDataForService(avail, svc, staffData);
  const slots = slotsFor(data, svc.durationMin, args.date, avail.bookings, avail.blocked, nowMs, args.staffId);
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
  const staff =
    best.staffId !== null ? { id: best.staffId, name: best.staffName ?? "" } : null;
  const booking = await insertBooking(db, best.avail.biz, best.service, best.slotMs, args.name, args.phone, staff);
  return { booking };
}

const bookSlotRequest = z.object({
  businessId: z.number().int().positive(),
  serviceId: z.number().int().positive(),
  startsAtMs: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(6).max(24),
  staffId: z.number().int().positive().optional(),
});

async function bookSlot(db: Db, rawArgs: unknown) {
  const args = bookSlotRequest.parse(rawArgs);
  const biz = await requireBusiness(db, args.businessId);
  if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
  const svc = svcRows[0];
  if (!svc || svc.businessId !== biz.id || !svc.active) throw new Error("Onbekende dienst bij deze zaak.");
  const nowMs = Date.now();
  const availability = await loadAvailability(db, [biz.id], nowMs);
  const avail = availability.get(biz.id);
  if (!avail) throw new Error("Zaak niet gevonden.");
  const staffData = await loadStaffData(db, [biz.id]);
  let chosenStaff: { id: number; name: string } | null = null;
  if (args.staffId !== undefined) {
    const member = await requireStaff(db, biz.id, args.staffId);
    const linkedIds = staffData.serviceStaffIds.get(svc.id) ?? [];
    if (linkedIds.length > 0 && !linkedIds.includes(args.staffId)) {
      throw new Error("Deze medewerker voert deze dienst niet uit.");
    }
    chosenStaff = { id: member.id, name: member.name };
  }
  const data = bizDataForService(avail, svc, staffData);
  const dateStr = dateStrOf(brusselsDateOf(args.startsAtMs));
  const slot = slotsFor(data, svc.durationMin, dateStr, avail.bookings, avail.blocked, nowMs, args.staffId).find(
    (s) => s.startsAtMs === args.startsAtMs,
  );
  if (!slot) throw new Error("Dat tijdstip bestaat niet (meer). Kies een ander moment.");
  if (slot.freeSeats <= 0) throw new Error("Dat tijdstip is net volzet. Kies een ander moment.");
  if (!chosenStaff) {
    if (slot.staffId !== null) chosenStaff = { id: slot.staffId, name: slot.staffName ?? "" };
  }
  const booking = await insertBooking(db, biz, svc, args.startsAtMs, args.name, args.phone, chosenStaff);
  return { booking };
}

const myBookingsRequest = z.object({ phone: z.string().trim().min(6).max(24) });

async function myBookings(db: Db, rawArgs: unknown) {
  const args = myBookingsRequest.parse(rawArgs);
  const rows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.customerPhone, normalizePhone(args.phone)))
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

/** Zoekt een bevestigde boeking via referentiecode, of via id + telefoon. */
async function findBookingForCustomer(
  db: Db,
  args: { referenceCode?: string; bookingId?: number; phone?: string },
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
  if (row.status !== "confirmed") throw new Error("Deze boeking is al geannuleerd.");
  return row;
}

/** Laadt de zaak + dienst van een boeking, of gooit een Nederlandse fout. */
async function bookingService(db: Db, booking: BookingRow): Promise<{ biz: BusinessRow; service: ServiceRow }> {
  const biz = await requireBusiness(db, booking.businessId);
  if (booking.serviceId === null) throw new Error("Deze boeking heeft geen dienst meer om te verzetten.");
  const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, booking.serviceId));
  const service = svcRows[0];
  if (!service || service.businessId !== biz.id || !service.active) {
    throw new Error("De dienst van deze boeking bestaat niet meer bij deze zaak.");
  }
  return { biz, service };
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

/** Eerste vrije slot voor de zaak + dienst van een boeking, exclusief de
 *  boeking zelf (zodat het oude slot het nieuwe niet blokkeert). Houdt
 *  rekening met pauzes, buffers, medewerkers, blokkades en sluitingsdagen.
 *  Had de boeking een vaste medewerker, dan geldt die ook voor het nieuwe
 *  slot. */
async function firstSlotForBooking(
  db: Db,
  booking: BookingRow,
  service: ServiceRow,
  nowMs: number,
  onlyDateStr?: string,
  timeWindow?: TimeWindow,
): Promise<{ startsAtMs: number; staffId: number | null; staffName: string | null } | null> {
  const availability = await loadAvailability(db, [booking.businessId], nowMs);
  const avail = availability.get(booking.businessId);
  if (!avail) return null;
  const staffData = await loadStaffData(db, [booking.businessId]);
  const data = bizDataForService(avail, service, staffData);
  const bookings = avail.bookings.filter((b) => b.id !== booking.id);
  const slot = firstFreeSlot(
    data,
    service.durationMin,
    bookings,
    avail.blocked,
    nowMs,
    onlyDateStr,
    booking.staffId ?? undefined,
    timeWindow,
  );
  return slot ? { startsAtMs: slot.startsAtMs, staffId: slot.staffId, staffName: slot.staffName } : null;
}

const rescheduleBookingRequest = z.object({
  referenceCode: z.string().trim().min(1).max(20).optional(),
  bookingId: z.number().int().positive().optional(),
  phone: z.string().trim().min(6).max(24).optional(),
  startsAtMs: z.number().int().positive(),
});

async function rescheduleBooking(db: Db, rawArgs: unknown) {
  const args = rescheduleBookingRequest.parse(rawArgs);
  const booking = await findBookingForCustomer(db, args);
  const { biz, service } = await bookingService(db, booking);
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
  const staffData = await loadStaffData(db, [biz.id]);
  const data = bizDataForService(avail, service, staffData);
  const bookings = avail.bookings.filter((b) => b.id !== booking.id);
  const slot = slotsFor(
    data,
    service.durationMin,
    dateStr,
    bookings,
    avail.blocked,
    nowMs,
    booking.staffId ?? undefined,
  ).find((s) => s.startsAtMs === args.startsAtMs);
  if (!slot) throw new Error("Dat tijdstip bestaat niet (meer). Kies een ander moment.");
  if (slot.freeSeats <= 0) throw new Error("Dat tijdstip is niet (meer) vrij. Kies een ander moment.");
  const staff =
    booking.staffId !== null
      ? { id: booking.staffId, name: booking.staffName }
      : slot.staffId !== null
        ? { id: slot.staffId, name: slot.staffName ?? "" }
        : null;
  const moved = await moveBooking(db, booking, args.startsAtMs, staff);
  const reviewed = await reviewedBookingIds(db, [moved.id]);
  return { booking: toBookingOut(moved, reviewed.has(moved.id)) };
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
  return {
    reviews: reviewRows.map((r) => ({
      id: r.id,
      rating: r.rating,
      text: r.text,
      customerName: r.customerName,
      createdAtMs: r.createdAt,
    })),
    ratingAvg: stat.ratingAvg,
    reviewCount: stat.reviewCount,
  };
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
      name: z.string().max(80).nullable().optional(),
      afterMin: z.number().int().min(0).max(1439).nullable().optional(),
      beforeMin: z.number().int().min(0).max(1439).nullable().optional(),
      manage: z.enum(["cancel", "reschedule"]).nullable().optional(),
      refCode: z.string().max(20).nullable().optional(),
      managePhone: z.string().max(24).nullable().optional(),
      manageTarget: z
        .object({
          onlyDateStr: z.string().nullable(),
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
        })
        .nullable()
        .optional(),
    })
    .optional(),
});

async function aiChat(db: Db, rawArgs: unknown) {
  const args = aiChatRequest.parse(rawArgs);
  let state: AiState = {
    category: args.state?.category ?? null,
    templateId: args.state?.templateId ?? null,
    timing: args.state?.timing ?? null,
    name: args.state?.name ?? null,
    afterMin: args.state?.afterMin ?? null,
    beforeMin: args.state?.beforeMin ?? null,
    manage: args.state?.manage ?? null,
    refCode: args.state?.refCode ?? null,
    managePhone: args.state?.managePhone ?? null,
    manageTarget: args.state?.manageTarget ?? null,
    pendingReschedule: args.state?.pendingReschedule ?? null,
  };
  // Deterministische extractie (geen LLM in de standalone-versie).
  state = keywordExtract(args.messages, state);

  const lastUser = [...args.messages].reverse().find((m) => m.role === "user");
  if (lastUser) state = applyExactMatch(state, lastUser.content);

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
        manageTarget: null,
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
  } | null = null;
  let noAvailability = false;
  let assistantMessage = "";
  let manageQuickReplies: string[] = [];

  // Beheer van een bestaande boeking gaat vóór het boeken van een nieuwe:
  // "annuleer mijn boeking" mag nooit een nieuw voorstel opleveren.
  if (state.manage && lastUser) {
    const handled = await handleManageChat(db, state, lastUser.content);
    assistantMessage = handled.message;
    manageQuickReplies = handled.quickReplies;
    state = handled.state;
  }

  // Een tijdvenster zonder expliciete timing ("ik kan elke dag na 16 uur")
  // betekent: zo snel mogelijk binnen dat venster. De timing zelf wordt
  // niet opgeslagen, zodat een latere expliciete dag ("morgen") nog werkt.
  const effectiveTiming: TimingPref | null =
    state.timing ?? (state.afterMin != null || state.beforeMin != null ? "asap" : null);

  if (!state.manage && state.category && state.templateId && effectiveTiming) {
    const template = getTemplate(state.category, state.templateId);
    if (template) {
      const nowMs = Date.now();
      const today = dateStrOf(brusselsDateOf(nowMs));
      const onlyDate =
        effectiveTiming === "today" ? today : effectiveTiming === "tomorrow" ? addDays(today, 1) : undefined;
      const best = await findEarliestCandidate(db, state.category, state.templateId, nowMs, onlyDate, undefined, {
        afterMin: state.afterMin,
        beforeMin: state.beforeMin,
      });
      if (best) {
        proposal = {
          businessId: best.avail.biz.id,
          businessName: best.avail.biz.name,
          businessAddress: best.avail.biz.address,
          serviceId: best.service.id,
          startsAtMs: best.slotMs,
          serviceLabel: best.service.label,
          durationMin: best.service.durationMin,
          priceCents: best.service.priceCents,
        };
        assistantMessage = `Goed nieuws — ik heb de eerste vrije plek gevonden voor ${template.label.toLowerCase()}${formatTimeWindow(state)}: ${best.avail.biz.name}. Bekijk hem hieronder en bevestig je boeking.`;
      } else {
        noAvailability = true;
        const whenText =
          effectiveTiming === "today" ? "vandaag" : effectiveTiming === "tomorrow" ? "morgen" : "de komende twee weken";
        assistantMessage = `Er is ${whenText} helaas nergens een vrije plek voor ${template.label.toLowerCase()}${formatTimeWindow(state)} in je buurt. Wil je een ander moment proberen?`;
        // Alleen de timing resetten: het tijdvenster ("na 16 uur") blijft
        // gelden als de gebruiker daarna een andere dag kiest.
        state = { ...state, timing: null };
      }
    }
  }
  if (!assistantMessage) assistantMessage = templateQuestion(state);

  return {
    assistantMessage,
    quickReplies: proposal ? [] : state.manage ? manageQuickReplies : quickRepliesFor(state),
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
  const biz = rows[0];
  if (!biz || hashAccessCode(biz.slug, args.accessCode) !== biz.accessCodeHash) {
    throw new Error("E-mailadres of toegangscode klopt niet.");
  }
  return { business: toBusinessOut(biz) };
}

const getBusinessDashboardRequest = z.object({ ...authFields });

async function getBusinessDashboard(db: Db, rawArgs: unknown) {
  const args = getBusinessDashboardRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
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
  return {
    business: toBusinessOut(biz),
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
    bookings: bookingRows.map((b) => toBookingOut(b, reviewed.has(b.id))),
    staff: (staffData.staffByBusiness.get(biz.id) ?? []).map(toStaffOut),
    staffBlocks: staffBlockRows.map((b) => ({
      id: b.id,
      staffId: b.staffId,
      startsAtMs: b.startsAt,
      endsAtMs: b.endsAt,
      reason: b.reason,
    })),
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

const getStatsRequest = z.object({
  ...authFields,
  period: z.enum(["week", "month"]).optional(),
});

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
  for (const b of bookingRows) {
    if (b.status === "confirmed" && b.startsAt > nowMs) upcomingCount += 1;
    if (!inPeriod(b.startsAt)) continue;
    if (b.status === "cancelled") {
      cancelledCount += 1;
      continue;
    }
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

  return {
    revenueByDay,
    revenueTotalCents,
    occupancyRate,
    popularServices,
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

export const Actions = {
  getCatalog,
  findEarliest,
  listBusinesses,
  getBusiness,
  getSlots,
  bookEarliest,
  bookSlot,
  myBookings,
  getBookingByRef,
  cancelMyBooking,
  rescheduleBooking,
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
  getCustomers,
  updateCustomerNote,
  markNoShow,
  getStats,
};

export type Actions = typeof Actions;
