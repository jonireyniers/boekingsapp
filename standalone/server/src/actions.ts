// Standalone port of the Boekingsapp Lokeren server actions (Muse Spaces).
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
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import * as schema from "./schema.js";
import {
  CATEGORIES,
  HORIZON_DAYS,
  addDays,
  brusselsDateOf,
  dateStrOf,
  firstFreeSlot,
  getTemplate,
  hmOf,
  parseHm,
  sha256Hex,
  slotsFor,
  type BizData,
  type BlockedSpan,
  type BookingSpan,
  type CategoryId,
} from "./engine.js";
import type { Db } from "./db.js";

const categoryId = z.enum(["kapper", "restaurant", "schoonheid"]);
const okResponse = z.object({ ok: z.literal(true) });

// --- Shared helpers -----------------------------------------------------------

type BusinessRow = typeof schema.businesses.$inferSelect;
type ServiceRow = typeof schema.services.$inferSelect;
type BookingRow = typeof schema.bookings.$inferSelect;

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
  for (const biz of bizRows) {
    const windowsByWeekday = new Map<number, { openMin: number; closeMin: number }[]>();
    for (const h of hourRows) {
      if (h.businessId !== biz.id) continue;
      const list = windowsByWeekday.get(h.weekday) ?? [];
      list.push({ openMin: h.openMin, closeMin: h.closeMin });
      windowsByWeekday.set(h.weekday, list);
    }
    out.set(biz.id, {
      biz,
      data: { id: biz.id, seats: biz.seats, windowsByWeekday },
      bookings: bookingRows
        .filter((b) => b.businessId === biz.id)
        .map((b) => ({ startsAtMs: b.startsAt, durationMin: b.durationMin })),
      blocked: blockedRows
        .filter((b) => b.businessId === biz.id)
        .map((b) => ({ startsAtMs: b.startsAt, endsAtMs: b.endsAt })),
    });
  }
  return out;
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
  active: z.boolean(),
});

function toServiceOut(row: ServiceRow): z.infer<typeof serviceOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    templateId: row.templateId,
    label: row.label,
    durationMin: row.durationMin,
    priceCents: row.priceCents,
    active: row.active,
  };
}

const bookingOut = z.object({
  id: z.number(),
  businessId: z.number(),
  businessName: z.string(),
  businessAddress: z.string(),
  category: z.string(),
  serviceLabel: z.string(),
  startsAtMs: z.number(),
  durationMin: z.number(),
  priceCents: z.number().nullable(),
  customerName: z.string(),
  customerPhone: z.string(),
  status: z.enum(["confirmed", "cancelled"]),
  cancelledBy: z.enum(["customer", "business"]).nullable(),
});

function toBookingOut(row: BookingRow): z.infer<typeof bookingOut> {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: row.businessName,
    businessAddress: row.businessAddress,
    category: row.category,
    serviceLabel: row.serviceLabel,
    startsAtMs: row.startsAt,
    durationMin: row.durationMin,
    priceCents: row.priceCents,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    status: row.status,
    cancelledBy: row.cancelledBy,
  };
}

async function insertBooking(
  db: Db,
  biz: BusinessRow,
  service: ServiceRow,
  startsAtMs: number,
  customerName: string,
  customerPhone: string,
): Promise<z.infer<typeof bookingOut>> {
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
    })
    .returning();
  const row = result[0];
  if (!row) throw new Error("Boeken is niet gelukt. Probeer het opnieuw.");
  return toBookingOut(row);
}

interface Candidate {
  avail: BizAvailability;
  service: ServiceRow;
  slotMs: number;
}

/** Soonest free slot across all active businesses offering this template service. */
async function findEarliestCandidate(
  db: Db,
  catId: CategoryId,
  templateId: string,
  nowMs: number,
  onlyDateStr?: string,
): Promise<Candidate | null> {
  const bizRows = await db
    .select()
    .from(schema.businesses)
    .where(and(eq(schema.businesses.category, catId), eq(schema.businesses.status, "actief")));
  if (bizRows.length === 0) return null;
  const services = (await activeServices(db, bizRows.map((b) => b.id))).filter(
    (s) => s.templateId === templateId,
  );
  if (services.length === 0) return null;
  const availability = await loadAvailability(db, bizRows.map((b) => b.id), nowMs);
  let best: Candidate | null = null;
  for (const service of services) {
    const avail = availability.get(service.businessId);
    if (!avail) continue;
    const slot = firstFreeSlot(avail.data, service.durationMin, avail.bookings, avail.blocked, nowMs, onlyDateStr);
    if (slot && (!best || slot.startsAtMs < best.slotMs)) {
      best = { avail, service, slotMs: slot.startsAtMs };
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
}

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

// --- Actions ------------------------------------------------------------------

const hoursInput = z
  .array(
    z.object({
      weekday: z.number().int().min(0).max(6),
      open: z.string().regex(/^\d{2}:\d{2}$/),
      close: z.string().regex(/^\d{2}:\d{2}$/),
    }),
  )
  .max(28);

const serviceInput = z.object({
  templateId: z.string().max(40).nullable().optional(),
  label: z.string().trim().min(1).max(80),
  durationMin: z.number().int().min(10).max(480),
  priceCents: z.number().int().min(0).max(100000).nullable().optional(),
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
  return {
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
        }
      : null,
  };
}

const listBusinessesRequest = z.object({
  category: categoryId,
  templateId: z.string().min(1).max(40).optional(),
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
  const out = bizRows.map((biz) => {
    const own = services.filter((s) => s.businessId === biz.id);
    const relevant = args.templateId ? own.filter((s) => s.templateId === args.templateId) : own;
    const avail = availability.get(biz.id);
    let nextSlotMs: number | null = null;
    if (avail) {
      for (const svc of relevant) {
        const slot = firstFreeSlot(avail.data, svc.durationMin, avail.bookings, avail.blocked, nowMs);
        if (slot && (nextSlotMs === null || slot.startsAtMs < nextSlotMs)) nextSlotMs = slot.startsAtMs;
      }
    }
    return {
      id: biz.id,
      name: biz.name,
      address: biz.address,
      blurb: biz.blurb,
      seats: biz.seats,
      nextSlotMs,
      services: own.map(toServiceOut),
    };
  });
  out.sort((a, b) => (a.nextSlotMs ?? Number.MAX_SAFE_INTEGER) - (b.nextSlotMs ?? Number.MAX_SAFE_INTEGER));
  return { businesses: out };
}

const getSlotsRequest = z.object({
  businessId: z.number().int().positive(),
  serviceId: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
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
  return {
    slots: slotsFor(avail.data, svc.durationMin, args.date, avail.bookings, avail.blocked, nowMs),
  };
}

const bookEarliestRequest = z.object({
  category: categoryId,
  templateId: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(6).max(24),
});

async function bookEarliest(db: Db, rawArgs: unknown) {
  const args = bookEarliestRequest.parse(rawArgs);
  if (!getTemplate(args.category, args.templateId)) {
    throw new Error("Onbekende behandeling. Kies opnieuw wat je wil boeken.");
  }
  const best = await findEarliestCandidate(db, args.category, args.templateId, Date.now());
  if (!best) {
    throw new Error("Er is de komende twee weken nergens een vrije plek. Probeer later opnieuw.");
  }
  const booking = await insertBooking(db, best.avail.biz, best.service, best.slotMs, args.name, args.phone);
  return { booking };
}

const bookSlotRequest = z.object({
  businessId: z.number().int().positive(),
  serviceId: z.number().int().positive(),
  startsAtMs: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(6).max(24),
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
  const dateStr = dateStrOf(brusselsDateOf(args.startsAtMs));
  const slot = slotsFor(avail.data, svc.durationMin, dateStr, avail.bookings, avail.blocked, nowMs).find(
    (s) => s.startsAtMs === args.startsAtMs,
  );
  if (!slot) throw new Error("Dat tijdstip bestaat niet (meer). Kies een ander moment.");
  if (slot.freeSeats <= 0) throw new Error("Dat tijdstip is net volzet. Kies een ander moment.");
  const booking = await insertBooking(db, biz, svc, args.startsAtMs, args.name, args.phone);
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
  return { bookings: rows.map(toBookingOut) };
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
  await db
    .update(schema.bookings)
    .set({ status: "cancelled", cancelledBy: "customer" })
    .where(eq(schema.bookings.id, args.id));
  return { ok: true as const };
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

  if (state.category && state.templateId && state.timing) {
    const template = getTemplate(state.category, state.templateId);
    if (template) {
      const nowMs = Date.now();
      const today = dateStrOf(brusselsDateOf(nowMs));
      const onlyDate =
        state.timing === "today" ? today : state.timing === "tomorrow" ? addDays(today, 1) : undefined;
      const best = await findEarliestCandidate(db, state.category, state.templateId, nowMs, onlyDate);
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
        assistantMessage = `Goed nieuws — ik heb de eerste vrije plek gevonden voor ${template.label.toLowerCase()}: ${best.avail.biz.name}. Bekijk hem hieronder en bevestig je boeking.`;
      } else {
        noAvailability = true;
        const whenText =
          state.timing === "today" ? "vandaag" : state.timing === "tomorrow" ? "morgen" : "de komende twee weken";
        assistantMessage = `Er is ${whenText} helaas nergens een vrije plek voor ${template.label.toLowerCase()} in Lokeren. Wil je een ander moment proberen?`;
        state = { ...state, timing: null };
      }
    }
  }
  if (!assistantMessage) assistantMessage = templateQuestion(state);

  return {
    assistantMessage,
    quickReplies: proposal ? [] : quickRepliesFor(state),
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
    });
  }
  for (const h of args.hours) {
    await db.insert(schema.openingHours).values({
      businessId: biz.id,
      weekday: h.weekday,
      openMin: parseHm(h.open),
      closeMin: parseHm(h.close),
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
  const bookingRows = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.businessId, biz.id))
    .orderBy(asc(schema.bookings.startsAt));
  return {
    business: toBusinessOut(biz),
    services: svcRows.map(toServiceOut),
    hours: hourRows.map((h) => ({ weekday: h.weekday, open: hmOf(h.openMin), close: hmOf(h.closeMin) })),
    blocked: blockedRows.map((b) => ({
      id: b.id,
      startsAtMs: b.startsAt,
      endsAtMs: b.endsAt,
      reason: b.reason,
    })),
    bookings: bookingRows.map(toBookingOut),
  };
}

const updateBusinessProfileRequest = z.object({
  ...authFields,
  name: z.string().trim().min(2).max(80).optional(),
  address: z.string().trim().min(4).max(120).optional(),
  blurb: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(24).nullable().optional(),
  seats: z.number().int().min(1).max(50).optional(),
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
  await db.delete(schema.openingHours).where(eq(schema.openingHours.businessId, biz.id));
  for (const h of args.hours) {
    await db.insert(schema.openingHours).values({
      businessId: biz.id,
      weekday: h.weekday,
      openMin: parseHm(h.open),
      closeMin: parseHm(h.close),
    });
  }
  return { ok: true as const };
}

const addServiceRequest = z.object({ ...authFields, service: serviceInput });

async function addService(db: Db, rawArgs: unknown) {
  const args = addServiceRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const inserted = await db
    .insert(schema.services)
    .values({
      businessId: biz.id,
      templateId: args.service.templateId ?? null,
      label: args.service.label,
      durationMin: args.service.durationMin,
      priceCents: args.service.priceCents ?? null,
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Dienst toevoegen is niet gelukt.");
  return { service: toServiceOut(row) };
}

const updateServiceRequest = z.object({
  ...authFields,
  serviceId: z.number().int().positive(),
  label: z.string().trim().min(1).max(80).optional(),
  durationMin: z.number().int().min(10).max(480).optional(),
  priceCents: z.number().int().min(0).max(100000).nullable().optional(),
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
  if (args.active !== undefined) patch.active = args.active;
  if (Object.keys(patch).length > 0) {
    await db.update(schema.services).set(patch).where(eq(schema.services.id, svc.id));
  }
  const updated = await db.select().from(schema.services).where(eq(schema.services.id, svc.id));
  const row = updated[0] ?? svc;
  return { service: toServiceOut(row) };
}

const deleteServiceRequest = z.object({ ...authFields, serviceId: z.number().int().positive() });

async function deleteService(db: Db, rawArgs: unknown): Promise<z.infer<typeof okResponse>> {
  const args = deleteServiceRequest.parse(rawArgs);
  const biz = await authBusiness(db, args.businessId, args.accessCode);
  const rows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
  const svc = rows[0];
  if (!svc || svc.businessId !== biz.id) throw new Error("Dienst niet gevonden bij deze zaak.");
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
  getSlots,
  bookEarliest,
  bookSlot,
  myBookings,
  cancelMyBooking,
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
  cancelBusinessBooking,
};

export type Actions = typeof Actions;
