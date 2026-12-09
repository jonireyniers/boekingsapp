/**
 * Voorbeeldzaken als seed-data, zodat de app niet leeg is bij een
 * gloednieuwe database.
 *
 * - Idempotent: seedExamples doet NIETS als de businesses-tabel al rijen
 *   bevat (één count-check vooraan). Herhaald draaien is dus veilig.
 * - Alle voorbeeldzaken zijn duidelijk herkenbaar: de slug begint met
 *   "voorbeeld-" en de blurb begint met "Voorbeeldzaak — ".
 * - Toegangscode voor alle voorbeeldzaken: "demo1234" (demo-code, geen
 *   geheim; de hash wordt opgeslagen, nooit de code zelf).
 * - Diensten gebruiken waar mogelijk de templateIds uit CATEGORIES
 *   (server/src/engine.ts), zodat "eerst vrij" en de AI-chat ermee werken.
 *
 * Draaibaar op twee manieren:
 *   - Automatisch: server.ts roept seedExamples aan bij het opstarten
 *     als de businesses-tabel leeg is (na de migraties).
 *   - Handmatig: npx tsx server/src/seed.ts
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { db, pool, type Db } from "./db.js";
import { parseHm, sha256Hex } from "./engine.js";
import * as schema from "./schema.js";

/** Toegangscode (demo) voor alle voorbeeldzaken. */
export const EXAMPLE_ACCESS_CODE = "demo1234";

interface ExampleService {
  templateId: string;
  label: string;
  durationMin: number;
  priceCents: number | null;
}

interface ExampleStaff {
  name: string;
  role: string;
}

interface ExampleHours {
  weekday: number; // 0 = zondag … 6 = zaterdag
  open: string; // "HH:MM"
  close: string; // "HH:MM"
  breakStart?: string;
  breakEnd?: string;
}

interface ExampleBusiness {
  slug: string;
  name: string;
  category: "kapper" | "restaurant" | "schoonheid";
  address: string;
  blurb: string;
  contactName: string;
  email: string;
  phone: string;
  seats: number;
  city: string;
  postcode: string;
  cancelHours: number;
  bufferMin: number;
  services: ExampleService[];
  staff: ExampleStaff[];
  hours: ExampleHours[];
}

const LUNCH_BREAK = { breakStart: "12:30", breakEnd: "13:30" };

/** Ma–za, 09:00–18:00, met lunchpauze op weekdagen; zaterdag tot 17:00. */
function kapperHours(monToFriClose = "18:00", saturdayClose = "17:00"): ExampleHours[] {
  const hours: ExampleHours[] = [];
  for (let weekday = 1; weekday <= 5; weekday++) {
    hours.push({ weekday, open: "09:00", close: monToFriClose, ...LUNCH_BREAK });
  }
  hours.push({ weekday: 6, open: "09:00", close: saturdayClose });
  return hours;
}

/** Twee vensters per dag (lunch + diner) voor de opgegeven weekdagen. */
function restaurantHours(
  weekdays: number[],
  dinnerClose = "22:00",
  sundayDinnerClose = "21:00",
): ExampleHours[] {
  const hours: ExampleHours[] = [];
  for (const weekday of weekdays) {
    hours.push({ weekday, open: "11:30", close: "14:30" });
    hours.push({
      weekday,
      open: "17:30",
      close: weekday === 0 ? sundayDinnerClose : dinnerClose,
    });
  }
  return hours;
}

const EXAMPLE_BUSINESSES: ExampleBusiness[] = [
  {
    slug: "voorbeeld-kapper-lokeren",
    name: "Kapsalon Voorbeeld",
    category: "kapper",
    address: "Markt 12, 9160 Lokeren",
    blurb:
      "Voorbeeldzaak — probeer gerust een boeking te maken. Een kapper in het hart van Lokeren.",
    contactName: "Emma Voorbeeld",
    email: "voorbeeld-lokeren@boekingsapp.test",
    phone: "09 123 45 67",
    seats: 3,
    city: "Lokeren",
    postcode: "9160",
    cancelHours: 24,
    bufferMin: 10,
    services: [
      { templateId: "knippen-heren", label: "Knippen — heren", durationMin: 30, priceCents: 2400 },
      { templateId: "knippen-dames", label: "Knippen — dames", durationMin: 45, priceCents: 3800 },
      { templateId: "kleuren-knippen", label: "Kleuren & knippen", durationMin: 105, priceCents: 6900 },
      { templateId: "baard", label: "Baardverzorging", durationMin: 30, priceCents: 1900 },
    ],
    staff: [
      { name: "Emma", role: "Kapper" },
      { name: "Lotte", role: "Kapper" },
    ],
    hours: kapperHours(),
  },
  {
    slug: "voorbeeld-restaurant-gent",
    name: "Restaurant Voorbeeld",
    category: "restaurant",
    address: "Graslei 1, 9000 Gent",
    blurb:
      "Voorbeeldzaak — probeer gerust een boeking te maken. Een restaurant aan de Leie in Gent.",
    contactName: "Jeroen Voorbeeld",
    email: "voorbeeld-gent@boekingsapp.test",
    phone: "09 234 56 78",
    seats: 8,
    city: "Gent",
    postcode: "9000",
    cancelHours: 24,
    bufferMin: 0,
    services: [
      { templateId: "lunch", label: "Lunch", durationMin: 90, priceCents: null },
      { templateId: "diner", label: "Diner", durationMin: 120, priceCents: null },
      { templateId: "diner-groep", label: "Diner — groep (5+ personen)", durationMin: 150, priceCents: null },
    ],
    staff: [],
    hours: restaurantHours([2, 3, 4, 5, 6, 0]),
  },
  {
    slug: "voorbeeld-schoonheid-sint-niklaas",
    name: "Schoonheidssalon Voorbeeld",
    category: "schoonheid",
    address: "Stationsstraat 10, 9100 Sint-Niklaas",
    blurb:
      "Voorbeeldzaak — probeer gerust een boeking te maken. Een schoonheidssalon in Sint-Niklaas.",
    contactName: "Sophie Voorbeeld",
    email: "voorbeeld-sint-niklaas@boekingsapp.test",
    phone: "03 345 67 89",
    seats: 1,
    city: "Sint-Niklaas",
    postcode: "9100",
    cancelHours: 24,
    bufferMin: 0,
    services: [
      { templateId: "gelaat", label: "Gelaatsverzorging", durationMin: 60, priceCents: 5500 },
      { templateId: "massage", label: "Ontspanningsmassage", durationMin: 60, priceCents: 5000 },
      { templateId: "manicure", label: "Manicure", durationMin: 45, priceCents: 3200 },
    ],
    staff: [{ name: "Sophie", role: "Schoonheidsspecialiste" }],
    hours: [
      ...[1, 2, 3, 4, 5].map((weekday) => ({
        weekday,
        open: "09:00",
        close: "18:00",
        ...LUNCH_BREAK,
      })),
      { weekday: 6, open: "09:00", close: "16:00" },
    ],
  },
  {
    slug: "voorbeeld-kapper-aalst",
    name: "Kapsalon Voorbeeld Aalst",
    category: "kapper",
    address: "Grote Markt 5, 9300 Aalst",
    blurb:
      "Voorbeeldzaak — probeer gerust een boeking te maken. Een kapper op de Grote Markt in Aalst.",
    contactName: "Jonas Voorbeeld",
    email: "voorbeeld-aalst@boekingsapp.test",
    phone: "053 456 78 90",
    seats: 1,
    city: "Aalst",
    postcode: "9300",
    cancelHours: 24,
    bufferMin: 0,
    services: [
      { templateId: "knippen-heren", label: "Knippen — heren", durationMin: 30, priceCents: 2400 },
      { templateId: "baard", label: "Baardverzorging", durationMin: 30, priceCents: 1900 },
      { templateId: "kinderen", label: "Kinderknipbeurt", durationMin: 30, priceCents: 1700 },
    ],
    staff: [{ name: "Jonas", role: "Kapper" }],
    hours: kapperHours("18:00", "17:00").map((h) => ({
      ...h,
      breakStart: undefined,
      breakEnd: undefined,
    })),
  },
  {
    slug: "voorbeeld-restaurant-dendermonde",
    name: "Restaurant Voorbeeld Dendermonde",
    category: "restaurant",
    address: "Grote Markt 8, 9200 Dendermonde",
    blurb:
      "Voorbeeldzaak — probeer gerust een boeking te maken. Een restaurant op de Grote Markt in Dendermonde.",
    contactName: "Lies Voorbeeld",
    email: "voorbeeld-dendermonde@boekingsapp.test",
    phone: "052 567 89 01",
    seats: 6,
    city: "Dendermonde",
    postcode: "9200",
    cancelHours: 24,
    bufferMin: 0,
    services: [
      { templateId: "lunch", label: "Lunch", durationMin: 90, priceCents: null },
      { templateId: "diner", label: "Diner", durationMin: 120, priceCents: null },
    ],
    staff: [],
    hours: restaurantHours([3, 4, 5, 6, 0]),
  },
];

/**
 * Maakt de voorbeeldzaken aan. Doet NIETS (en geeft false terug) als de
 * businesses-tabel al rijen bevat. Geeft true terug als de seed is
 * uitgevoerd.
 */
export async function seedExamples(db: Db): Promise<boolean> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.businesses);
  if ((rows[0]?.n ?? 0) > 0) return false;

  const nowMs = Date.now();
  for (const biz of EXAMPLE_BUSINESSES) {
    const [inserted] = await db
      .insert(schema.businesses)
      .values({
        slug: biz.slug,
        name: biz.name,
        category: biz.category,
        address: biz.address,
        blurb: biz.blurb,
        contactName: biz.contactName,
        email: biz.email,
        phone: biz.phone,
        seats: biz.seats,
        city: biz.city,
        postcode: biz.postcode,
        cancelHours: biz.cancelHours,
        bufferMin: biz.bufferMin,
        accessCodeHash: sha256Hex(`${biz.slug}:${EXAMPLE_ACCESS_CODE}`),
        trialEndsAt: nowMs + 30 * 24 * 3600_000,
      })
      .returning();
    if (!inserted) throw new Error(`Voorbeeldzaak aanmaken is niet gelukt: ${biz.slug}.`);

    const staffIds: number[] = [];
    for (const s of biz.staff) {
      const [member] = await db
        .insert(schema.staff)
        .values({ businessId: inserted.id, name: s.name, role: s.role })
        .returning();
      if (member) staffIds.push(member.id);
    }

    for (const s of biz.services) {
      const [service] = await db
        .insert(schema.services)
        .values({
          businessId: inserted.id,
          templateId: s.templateId,
          label: s.label,
          durationMin: s.durationMin,
          priceCents: s.priceCents,
        })
        .returning();
      if (service) {
        // Elke medewerker van de zaak kan elke dienst uitvoeren.
        for (const staffId of staffIds) {
          await db.insert(schema.serviceStaff).values({ serviceId: service.id, staffId });
        }
      }
    }

    for (const h of biz.hours) {
      await db.insert(schema.openingHours).values({
        businessId: inserted.id,
        weekday: h.weekday,
        openMin: parseHm(h.open),
        closeMin: parseHm(h.close),
        breakStartMin: h.breakStart !== undefined ? parseHm(h.breakStart) : null,
        breakEndMin: h.breakEnd !== undefined ? parseHm(h.breakEnd) : null,
      });
    }
  }
  return true;
}

async function main(): Promise<void> {
  try {
    if (!process.env.DATABASE_URL) {
      console.error("DATABASE_URL ontbreekt. Zet DATABASE_URL in de omgeving en probeer opnieuw.");
      process.exitCode = 1;
      return;
    }
    const seeded = await seedExamples(db);
    console.log(
      seeded
        ? "Voorbeeldzaken aangemaakt."
        : "Seed overgeslagen: er staan al zaken in de database.",
    );
  } catch (err) {
    console.error("Seed mislukt:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

// Alleen uitvoeren als dit bestand direct wordt gestart
// (npx tsx server/src/seed.ts), niet bij import vanuit server.ts.
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  void main();
}
