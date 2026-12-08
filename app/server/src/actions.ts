import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import * as schema from "./schema";
import {
  CATEGORIES,
  HORIZON_DAYS,
  addDays,
  brusselsDateOf,
  dateStrOf,
  firstFreeSlot,
  getCategory,
  getTemplate,
  hmOf,
  parseHm,
  sha256Hex,
  slotsFor,
  type BizData,
  type BlockedSpan,
  type BookingSpan,
  type CategoryId,
} from "./engine";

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
  ctx: Ctx,
  businessIds: number[],
  nowMs: number,
): Promise<Map<number, BizAvailability>> {
  const db = ctx.db<typeof schema>();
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
        gte(schema.bookings.startsAt, new Date(nowMs - 24 * 3600_000)),
      ),
    );
  const blockedRows = await db
    .select()
    .from(schema.blockedPeriods)
    .where(
      and(inArray(schema.blockedPeriods.businessId, businessIds), gte(schema.blockedPeriods.endsAt, new Date(nowMs))),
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
        .map((b) => ({ startsAtMs: b.startsAt.getTime(), durationMin: b.durationMin })),
      blocked: blockedRows
        .filter((b) => b.businessId === biz.id)
        .map((b) => ({ startsAtMs: b.startsAt.getTime(), endsAtMs: b.endsAt.getTime() })),
    });
  }
  return out;
}

async function activeServices(ctx: Ctx, businessIds: number[]): Promise<ServiceRow[]> {
  if (businessIds.length === 0) return [];
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.services)
    .where(and(inArray(schema.services.businessId, businessIds), eq(schema.services.active, true)));
  return rows;
}

async function requireBusiness(ctx: Ctx, businessId: number): Promise<BusinessRow> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.businesses).where(eq(schema.businesses.id, businessId));
  const biz = rows[0];
  if (!biz) throw new Error("Zaak niet gevonden.");
  return biz;
}

/** Verifies the business access code; returns the business row. */
async function authBusiness(ctx: Ctx, businessId: number, accessCode: string): Promise<BusinessRow> {
  const biz = await requireBusiness(ctx, businessId);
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
    trialEndsAtMs: row.trialEndsAt.getTime(),
    createdAtMs: row.createdAt.getTime(),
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
    startsAtMs: row.startsAt.getTime(),
    durationMin: row.durationMin,
    priceCents: row.priceCents,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    status: row.status,
    cancelledBy: row.cancelledBy,
  };
}

async function insertBooking(
  ctx: Ctx,
  biz: BusinessRow,
  service: ServiceRow,
  startsAtMs: number,
  customerName: string,
  customerPhone: string,
): Promise<z.infer<typeof bookingOut>> {
  const db = ctx.db<typeof schema>();
  const result = await db
    .insert(schema.bookings)
    .values({
      businessId: biz.id,
      businessName: biz.name,
      businessAddress: biz.address,
      category: biz.category,
      serviceId: service.id,
      serviceLabel: service.label,
      startsAt: new Date(startsAtMs),
      durationMin: service.durationMin,
      priceCents: service.priceCents,
      customerName,
      customerPhone: normalizePhone(customerPhone),
    })
    .returning();
  const row = result[0];
  if (!row) throw new Error("Boeken is niet gelukt. Probeer het opnieuw.");
  ctx.invalidateQueries();
  return toBookingOut(row);
}

interface Candidate {
  avail: BizAvailability;
  service: ServiceRow;
  slotMs: number;
}

/** Soonest free slot across all active businesses offering this template service. */
async function findEarliestCandidate(
  ctx: Ctx,
  catId: CategoryId,
  templateId: string,
  nowMs: number,
  onlyDateStr?: string,
): Promise<Candidate | null> {
  const db = ctx.db<typeof schema>();
  const bizRows = await db
    .select()
    .from(schema.businesses)
    .where(and(eq(schema.businesses.category, catId), eq(schema.businesses.status, "actief")));
  if (bizRows.length === 0) return null;
  const services = (await activeServices(ctx, bizRows.map((b) => b.id))).filter(
    (s) => s.templateId === templateId,
  );
  if (services.length === 0) return null;
  const availability = await loadAvailability(ctx, bizRows.map((b) => b.id), nowMs);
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

// --- AI-assistent -------------------------------------------------------------

const timingPref = z.enum(["asap", "today", "tomorrow", "this_week"]);
type TimingPref = z.infer<typeof timingPref>;

const aiStateOut = z.object({
  category: categoryId.nullable(),
  templateId: z.string().nullable(),
  timing: timingPref.nullable(),
  name: z.string().nullable(),
});

interface AiState {
  category: CategoryId | null;
  templateId: string | null;
  timing: TimingPref | null;
  name: string | null;
}

const extractionSchema = z.object({
  category: z.enum(["kapper", "restaurant", "schoonheid"]).nullable(),
  templateId: z.string().nullable(),
  timing: timingPref.nullable(),
  name: z.string().nullable(),
  assistantMessage: z.string(),
});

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

export const Actions = {
  getCatalog: defineAction({
    description:
      "Returns the fixed categories with their standard service templates, plus how many real businesses are registered per category.",
    request: z.object({}),
    response: z.object({
      categories: z.array(
        z.object({
          id: categoryId,
          label: z.string(),
          tagline: z.string(),
          businessCount: z.number(),
          templates: z.array(
            z.object({
              id: z.string(),
              label: z.string(),
              durationMin: z.number(),
              priceCents: z.number().nullable(),
            }),
          ),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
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
    },
  }),

  findEarliest: defineAction({
    description: "Finds the soonest free slot across all active businesses offering a standard service.",
    request: z.object({ category: categoryId, templateId: z.string().min(1).max(40) }),
    response: z.object({
      match: z
        .object({
          businessId: z.number(),
          businessName: z.string(),
          businessAddress: z.string(),
          serviceId: z.number(),
          serviceLabel: z.string(),
          durationMin: z.number(),
          priceCents: z.number().nullable(),
          startsAtMs: z.number(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      if (!getTemplate(args.category, args.templateId)) {
        throw new Error("Onbekende behandeling. Kies opnieuw wat je wil boeken.");
      }
      const best = await findEarliestCandidate(ctx, args.category, args.templateId, Date.now());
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
    },
  }),

  listBusinesses: defineAction({
    description:
      "Lists the active businesses of a category with their services, sorted by next free slot (for the given template service when provided).",
    request: z.object({
      category: categoryId,
      templateId: z.string().min(1).max(40).optional(),
    }),
    response: z.object({
      businesses: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          address: z.string(),
          blurb: z.string(),
          seats: z.number(),
          nextSlotMs: z.number().nullable(),
          services: z.array(serviceOut),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const nowMs = Date.now();
      const bizRows = await db
        .select()
        .from(schema.businesses)
        .where(and(eq(schema.businesses.category, args.category), eq(schema.businesses.status, "actief")));
      const services = await activeServices(ctx, bizRows.map((b) => b.id));
      const availability = await loadAvailability(ctx, bizRows.map((b) => b.id), nowMs);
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
    },
  }),

  getSlots: defineAction({
    description: "Lists all slots (with free seats) for one business, service and Brussels date.",
    request: z.object({
      businessId: z.number().int().positive(),
      serviceId: z.number().int().positive(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    response: z.object({
      slots: z.array(z.object({ startsAtMs: z.number(), totalSeats: z.number(), freeSeats: z.number() })),
    }),
    async handler(ctx, args) {
      const biz = await requireBusiness(ctx, args.businessId);
      if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
      const db = ctx.db<typeof schema>();
      const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
      const svc = svcRows[0];
      if (!svc || svc.businessId !== biz.id || !svc.active) throw new Error("Onbekende dienst bij deze zaak.");
      const nowMs = Date.now();
      const today = dateStrOf(brusselsDateOf(nowMs));
      if (args.date < today || args.date > addDays(today, HORIZON_DAYS - 1)) {
        throw new Error("Kies een datum binnen de komende twee weken.");
      }
      const availability = await loadAvailability(ctx, [biz.id], nowMs);
      const avail = availability.get(biz.id);
      if (!avail) throw new Error("Zaak niet gevonden.");
      return {
        slots: slotsFor(avail.data, svc.durationMin, args.date, avail.bookings, avail.blocked, nowMs),
      };
    },
  }),

  bookEarliest: defineAction({
    description: "Books the soonest free slot for a standard service at whichever business is free first.",
    request: z.object({
      category: categoryId,
      templateId: z.string().min(1).max(40),
      name: z.string().trim().min(1).max(80),
      phone: z.string().trim().min(6).max(24),
    }),
    response: z.object({ booking: bookingOut }),
    async handler(ctx, args) {
      if (!getTemplate(args.category, args.templateId)) {
        throw new Error("Onbekende behandeling. Kies opnieuw wat je wil boeken.");
      }
      const best = await findEarliestCandidate(ctx, args.category, args.templateId, Date.now());
      if (!best) {
        throw new Error("Er is de komende twee weken nergens een vrije plek. Probeer later opnieuw.");
      }
      const booking = await insertBooking(ctx, best.avail.biz, best.service, best.slotMs, args.name, args.phone);
      return { booking };
    },
  }),

  bookSlot: defineAction({
    description: "Books one specific slot at one business for the given customer name and phone.",
    request: z.object({
      businessId: z.number().int().positive(),
      serviceId: z.number().int().positive(),
      startsAtMs: z.number().int().positive(),
      name: z.string().trim().min(1).max(80),
      phone: z.string().trim().min(6).max(24),
    }),
    response: z.object({ booking: bookingOut }),
    async handler(ctx, args) {
      const biz = await requireBusiness(ctx, args.businessId);
      if (biz.status !== "actief") throw new Error("Deze zaak neemt momenteel geen boekingen aan.");
      const db = ctx.db<typeof schema>();
      const svcRows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
      const svc = svcRows[0];
      if (!svc || svc.businessId !== biz.id || !svc.active) throw new Error("Onbekende dienst bij deze zaak.");
      const nowMs = Date.now();
      const availability = await loadAvailability(ctx, [biz.id], nowMs);
      const avail = availability.get(biz.id);
      if (!avail) throw new Error("Zaak niet gevonden.");
      const dateStr = dateStrOf(brusselsDateOf(args.startsAtMs));
      const slot = slotsFor(avail.data, svc.durationMin, dateStr, avail.bookings, avail.blocked, nowMs).find(
        (s) => s.startsAtMs === args.startsAtMs,
      );
      if (!slot) throw new Error("Dat tijdstip bestaat niet (meer). Kies een ander moment.");
      if (slot.freeSeats <= 0) throw new Error("Dat tijdstip is net volzet. Kies een ander moment.");
      const booking = await insertBooking(ctx, biz, svc, args.startsAtMs, args.name, args.phone);
      return { booking };
    },
  }),

  myBookings: defineAction({
    description: "Lists the bookings made with a phone number, soonest first, so a customer can find their own bookings.",
    request: z.object({ phone: z.string().trim().min(6).max(24) }),
    response: z.object({ bookings: z.array(bookingOut) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bookings)
        .where(eq(schema.bookings.customerPhone, normalizePhone(args.phone)))
        .orderBy(asc(schema.bookings.startsAt));
      return { bookings: rows.map(toBookingOut) };
    },
  }),

  cancelMyBooking: defineAction({
    description: "Cancels one of the customer's own bookings, verified by the phone number used to book.",
    request: z.object({ id: z.number().int().positive(), phone: z.string().trim().min(6).max(24) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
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
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  aiChat: defineAction({
    description:
      "Conversational AI booking assistant: understands a free-text request in Dutch, asks follow-up questions for what is still missing, and proposes the first free slot at a real registered business once category, service and timing are known.",
    request: z.object({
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
    }),
    response: z.object({
      assistantMessage: z.string(),
      quickReplies: z.array(z.string()),
      state: aiStateOut,
      proposal: z
        .object({
          businessId: z.number(),
          businessName: z.string(),
          businessAddress: z.string(),
          serviceId: z.number(),
          startsAtMs: z.number(),
          serviceLabel: z.string(),
          durationMin: z.number(),
          priceCents: z.number().nullable(),
        })
        .nullable(),
      noAvailability: z.boolean(),
    }),
    async handler(ctx, args) {
      let state: AiState = {
        category: args.state?.category ?? null,
        templateId: args.state?.templateId ?? null,
        timing: args.state?.timing ?? null,
        name: args.state?.name ?? null,
      };
      let modelMessage = "";
      try {
        const catalogText = CATEGORIES.map(
          (c) => `- ${c.id} (${c.label}): ${c.templates.map((t) => `${t.id} = ${t.label}`).join(", ")}`,
        ).join("\n");
        const transcript = args.messages
          .map((m) => `${m.role === "user" ? "Klant" : "Assistent"}: ${m.content}`)
          .join("\n");
        const prompt = `Je bent de boekingsassistent van een boekingsapp voor Lokeren (België). De klant schrijft in het Nederlands, soms met tikfouten. Jouw taak: begrijp wat de klant wil boeken en stel hooguit één korte vervolgvraag als er nog iets ontbreekt.

Catalogus (categorie-id met behandelings-id's):
${catalogText}

Gesprek tot nu toe:
${transcript}

Al bekende gegevens: categorie=${state.category ?? "onbekend"}, behandeling=${state.templateId ?? "onbekend"}, moment=${state.timing ?? "onbekend"}, naam=${state.name ?? "onbekend"}.

Regels:
- Haal alles uit het hele gesprek wat de klant al gezegd heeft, ook uit eerdere berichten. Vul alleen in wat de klant echt gezegd of gekozen heeft; gok niet.
- "Knippen" bij de kapper zonder meer uitleg betekent dat je nog niet weet of het heren, dames, kleuren & knippen, baardverzorging of een kinderknipbeurt is: laat de behandeling dan leeg en vraag ernaar.
- Moment: "zo snel mogelijk", "snel" of "eerste vrije" betekent asap; "vandaag" betekent today; "morgen" betekent tomorrow; "deze week" betekent this_week. Niet gezegd betekent leeg.
- De naam vul je alleen in als de klant zijn of haar naam echt genoemd heeft.
- Je vervolgvraag in assistantMessage gaat alleen over het eerste dat nog ontbreekt, in deze volgorde: categorie, behandeling, moment. Vraag niet naar de naam of het telefoonnummer; die vult de klant in bij het bevestigen van de boeking.
- Als alles bekend is, bevestig dan kort wat je gaat opzoeken, bijvoorbeeld "Ik zoek de eerste vrije kapper voor knippen — heren, zo snel mogelijk." Verzin zelf geen zaak, tijdstip of prijs.
- Antwoord altijd in het Nederlands, vriendelijk en kort, hooguit twee zinnen.`;
        const result = await ctx.inference.complete(prompt, { schema: extractionSchema });
        if (result.category) state.category = result.category;
        if (result.templateId) state.templateId = result.templateId;
        if (result.timing) state.timing = result.timing;
        if (result.name) state.name = result.name;
        modelMessage = result.assistantMessage.trim();
      } catch {
        state = keywordExtract(args.messages, state);
      }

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
      let assistantMessage = modelMessage;

      if (state.category && state.templateId && state.timing) {
        const template = getTemplate(state.category, state.templateId);
        if (template) {
          const nowMs = Date.now();
          const today = dateStrOf(brusselsDateOf(nowMs));
          const onlyDate =
            state.timing === "today" ? today : state.timing === "tomorrow" ? addDays(today, 1) : undefined;
          const best = await findEarliestCandidate(ctx, state.category, state.templateId, nowMs, onlyDate);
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
    },
  }),

  // --- Voor zaken -------------------------------------------------------------

  registerBusiness: defineAction({
    description:
      "Registers a real business with its services and opening hours; starts the free 30-day pilot period. Returns the business and its id, which the owner uses with their chosen access code to log in.",
    request: z.object({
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
    }),
    response: z.object({ business: businessOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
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
          trialEndsAt: new Date(nowMs + 30 * 24 * 3600_000),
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
      ctx.invalidateQueries();
      return { business: toBusinessOut(biz) };
    },
  }),

  loginBusiness: defineAction({
    description: "Logs a business owner in with email + access code and returns the business profile.",
    request: z.object({
      email: z.string().trim().email().max(120),
      accessCode: z.string().min(1).max(64),
    }),
    response: z.object({ business: businessOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.businesses)
        .where(eq(schema.businesses.email, args.email.toLowerCase()));
      const biz = rows[0];
      if (!biz || hashAccessCode(biz.slug, args.accessCode) !== biz.accessCodeHash) {
        throw new Error("E-mailadres of toegangscode klopt niet.");
      }
      return { business: toBusinessOut(biz) };
    },
  }),

  getBusinessDashboard: defineAction({
    description:
      "Returns everything a business owner manages: profile, services, opening hours, blocked periods and all bookings.",
    request: z.object({ ...authFields }),
    response: z.object({
      business: businessOut,
      services: z.array(serviceOut),
      hours: z.array(
        z.object({ weekday: z.number(), open: z.string(), close: z.string() }),
      ),
      blocked: z.array(
        z.object({
          id: z.number(),
          startsAtMs: z.number(),
          endsAtMs: z.number(),
          reason: z.string(),
        }),
      ),
      bookings: z.array(bookingOut),
    }),
    async handler(ctx, args) {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      const db = ctx.db<typeof schema>();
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
          startsAtMs: b.startsAt.getTime(),
          endsAtMs: b.endsAt.getTime(),
          reason: b.reason,
        })),
        bookings: bookingRows.map(toBookingOut),
      };
    },
  }),

  updateBusinessProfile: defineAction({
    description: "Updates a business's public profile fields and active/paused status (owner only).",
    request: z.object({
      ...authFields,
      name: z.string().trim().min(2).max(80).optional(),
      address: z.string().trim().min(4).max(120).optional(),
      blurb: z.string().trim().max(200).optional(),
      phone: z.string().trim().max(24).nullable().optional(),
      seats: z.number().int().min(1).max(50).optional(),
      status: z.enum(["actief", "gepauzeerd"]).optional(),
    }),
    response: z.object({ business: businessOut }),
    async handler(ctx, args) {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      const patch: Partial<typeof schema.businesses.$inferInsert> = {};
      if (args.name !== undefined) patch.name = args.name;
      if (args.address !== undefined) patch.address = args.address;
      if (args.blurb !== undefined) patch.blurb = args.blurb;
      if (args.phone !== undefined) patch.phone = args.phone;
      if (args.seats !== undefined) patch.seats = args.seats;
      if (args.status !== undefined) patch.status = args.status;
      if (Object.keys(patch).length === 0) return { business: toBusinessOut(biz) };
      const db = ctx.db<typeof schema>();
      const updated = await db
        .update(schema.businesses)
        .set(patch)
        .where(eq(schema.businesses.id, biz.id))
        .returning();
      const row = updated[0] ?? biz;
      ctx.invalidateQueries();
      return { business: toBusinessOut(row) };
    },
  }),

  updateOpeningHours: defineAction({
    description: "Replaces a business's full opening-hours schedule (owner only).",
    request: z.object({ ...authFields, hours: hoursInput }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      for (const h of args.hours) {
        if (parseHm(h.close) <= parseHm(h.open)) {
          throw new Error("Het sluitingsuur moet na het openingsuur liggen.");
        }
      }
      const db = ctx.db<typeof schema>();
      await db.delete(schema.openingHours).where(eq(schema.openingHours.businessId, biz.id));
      for (const h of args.hours) {
        await db.insert(schema.openingHours).values({
          businessId: biz.id,
          weekday: h.weekday,
          openMin: parseHm(h.open),
          closeMin: parseHm(h.close),
        });
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addService: defineAction({
    description: "Adds a bookable service to a business (owner only).",
    request: z.object({ ...authFields, service: serviceInput }),
    response: z.object({ service: serviceOut }),
    async handler(ctx, args) {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      const db = ctx.db<typeof schema>();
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
      ctx.invalidateQueries();
      return { service: toServiceOut(row) };
    },
  }),

  updateService: defineAction({
    description: "Edits one of a business's services, or activates/deactivates it (owner only).",
    request: z.object({
      ...authFields,
      serviceId: z.number().int().positive(),
      label: z.string().trim().min(1).max(80).optional(),
      durationMin: z.number().int().min(10).max(480).optional(),
      priceCents: z.number().int().min(0).max(100000).nullable().optional(),
      active: z.boolean().optional(),
    }),
    response: z.object({ service: serviceOut }),
    async handler(ctx, args) {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      const db = ctx.db<typeof schema>();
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
      ctx.invalidateQueries();
      return { service: toServiceOut(row) };
    },
  }),

  deleteService: defineAction({
    description: "Removes one of a business's services (owner only). Existing bookings keep their snapshot.",
    request: z.object({ ...authFields, serviceId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.services).where(eq(schema.services.id, args.serviceId));
      const svc = rows[0];
      if (!svc || svc.businessId !== biz.id) throw new Error("Dienst niet gevonden bij deze zaak.");
      await db.delete(schema.services).where(eq(schema.services.id, svc.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addBlockedPeriod: defineAction({
    description: "Blocks a period in a business's agenda so no bookings can land in it (owner only).",
    request: z.object({
      ...authFields,
      startsAtMs: z.number().int().positive(),
      endsAtMs: z.number().int().positive(),
      reason: z.string().trim().max(120).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      if (args.endsAtMs <= args.startsAtMs) throw new Error("Het einde moet na het begin liggen.");
      const db = ctx.db<typeof schema>();
      await db.insert(schema.blockedPeriods).values({
        businessId: biz.id,
        startsAt: new Date(args.startsAtMs),
        endsAt: new Date(args.endsAtMs),
        reason: args.reason ?? "",
      });
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  removeBlockedPeriod: defineAction({
    description: "Removes one blocked period from a business's agenda (owner only).",
    request: z.object({ ...authFields, blockedId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.blockedPeriods)
        .where(eq(schema.blockedPeriods.id, args.blockedId));
      const row = rows[0];
      if (!row || row.businessId !== biz.id) throw new Error("Geblokkeerde periode niet gevonden.");
      await db.delete(schema.blockedPeriods).where(eq(schema.blockedPeriods.id, row.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  cancelBusinessBooking: defineAction({
    description: "Cancels a booking in the business's own agenda (owner only).",
    request: z.object({ ...authFields, bookingId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const biz = await authBusiness(ctx, args.businessId, args.accessCode);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.bookings).where(eq(schema.bookings.id, args.bookingId));
      const row = rows[0];
      if (!row || row.businessId !== biz.id) throw new Error("Boeking niet gevonden in jouw agenda.");
      if (row.status === "cancelled") throw new Error("Deze boeking was al geannuleerd.");
      await db
        .update(schema.bookings)
        .set({ status: "cancelled", cancelledBy: "business" })
        .where(eq(schema.bookings.id, row.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;
