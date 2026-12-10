// Batch 6 checks — draaien met `npx tsx server/src/batch6.test.ts`.
// Geen database nodig: alleen pure functies (pakket-medewerkersdoorsnede,
// boeken-voor-een-ander, drukte-indicator, omzet per medewerker, LLM-intentie
// met bookedFor) plus regressies op batch 1–5 en de chat. DB-afhankelijke
// acties (pakket-CRUD, bookSlot/getSlots met pakket, getBusyLevel,
// getStats met revenueByStaff, vestiging-CRUD, login op een vestiging,
// migratie 0009) worden morgenochtend live geverifieerd op Railway.
// Dit bestand zit NIET in de server-build (uitgesloten in
// server/tsconfig.json).
import {
  applyLlmIntent,
  buildBookingsCsv,
  computeBusyLevel,
  computeBusyStats,
  computeRevenueByStaff,
  detectBookedFor,
  detectManageIntent,
  detectWish,
  discountedPriceCents,
  freshAiState,
  keywordExtract,
  packageEligibleStaffIds,
  parsePartySize,
  parseTimeWindow,
} from "./actions";
import { parseLlmIntentJson } from "./llm";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
  } else {
    failed++;
    failures.push(`${name}: verwacht ${JSON.stringify(expected)}, kreeg ${JSON.stringify(actual)}`);
  }
}

function checkTrue(name: string, value: unknown): void {
  check(name, value === true, true);
}

// --- 1. Pakketten: medewerkersdoorsnede ---------------------------------------------

type PkgService = Parameters<typeof packageEligibleStaffIds>[0][number];
type PkgStaffData = Parameters<typeof packageEligibleStaffIds>[1];

const svc = (id: number): PkgService => ({
  id,
  businessId: 1,
  templateId: null,
  label: `Dienst ${id}`,
  durationMin: 30,
  priceCents: 1000,
  bufferMin: null,
  active: true,
});

const staffData = (links: Record<number, number[]>): PkgStaffData => ({
  staffByBusiness: new Map(),
  serviceStaffIds: new Map(Object.entries(links).map(([k, v]) => [Number(k), v])),
  blocksByStaff: new Map(),
});

// Geen enkele dienst beperkt de medewerker (stoel-gebaseerd) -> null.
check("pakket: geen beperking -> null", packageEligibleStaffIds([svc(1), svc(2)], staffData({})), null);
// Eén dienst met één medewerker -> die medewerker.
check("pakket: één dienst, één medewerker", packageEligibleStaffIds([svc(1)], staffData({ 1: [7] })), [7]);
// Doorsnede van twee diensten: alleen Emma kan beide.
check(
  "pakket: doorsnede",
  packageEligibleStaffIds([svc(1), svc(2)], staffData({ 1: [7, 8], 2: [7] })),
  [7],
);
// Eén dienst zonder beperking telt niet mee in de doorsnede.
check(
  "pakket: onbeperkte dienst telt niet mee",
  packageEligibleStaffIds([svc(1), svc(2)], staffData({ 1: [7, 8] })),
  [7, 8],
);
// Niemand kan alle diensten -> lege lijst (niet boekbaar).
check(
  "pakket: niemand kan alles -> []",
  packageEligibleStaffIds([svc(1), svc(2)], staffData({ 1: [7], 2: [8] })),
  [],
);

// --- 2. Boeken voor iemand anders ---------------------------------------------------

check("boek-voor: voor mijn moeder", detectBookedFor("boek een knipbeurt voor mijn moeder"), "Moeder");
check("boek-voor: voor mijn vader", detectBookedFor("boek een knipbeurt voor mijn vader"), "Vader");
check("boek-voor: voor Jan", detectBookedFor("boek een knipbeurt voor Jan"), "Jan");
check("boek-voor: voor Jan Jansen", detectBookedFor("boek een knipbeurt voor Jan Jansen"), "Jan Jansen");
check(
  "boek-voor: dagwoord is geen naamdeel",
  detectBookedFor("boek een knipbeurt voor mijn moeder morgen"),
  "Moeder",
);
check(
  "boek-voor: via 'naar de kapper'",
  detectBookedFor("kan ik morgen naar de kapper voor mijn moeder"),
  "Moeder",
);
check("boek-voor: voor mezelf -> null", detectBookedFor("boek een knipbeurt voor mezelf"), null);
check("boek-voor: voor mij -> null", detectBookedFor("boek een knipbeurt voor mij"), null);
check(
  "boek-voor: voor iemand anders -> null",
  detectBookedFor("boek een knipbeurt voor iemand anders"),
  null,
);
check("boek-voor: geen boekwerkwoord -> null", detectBookedFor("dit is voor mijn moeder"), null);
check(
  "boek-voor: 'en mij' is geen naamdeel",
  detectBookedFor("boek een knipbeurt voor mijn moeder en mij"),
  "Moeder",
);

// Keyword-extractie: de naam blijft bewaard over beurten heen.
const chatState = keywordExtract(
  [{ role: "user", content: "boek een knipbeurt voor mijn moeder morgen om 16 uur" }],
  freshAiState,
);
check("boek-voor: keywordExtract bewaart naam", chatState.bookedFor, "Moeder");
check("boek-voor: keywordExtract herkent kapper", chatState.category, "kapper");
const chatState2 = keywordExtract(
  [{ role: "user", content: "knippen — heren" }],
  { ...chatState, bookedFor: "Moeder" },
);
check("boek-voor: naam blijft staan in volgende beurt", chatState2.bookedFor, "Moeder");

// LLM-intentie: bookedFor wordt overgelegd; een nieuwe categorie wist hem.
const llmIntent = parseLlmIntentJson(
  JSON.stringify({
    intent: "book",
    category: "kapper",
    templateId: "knippen-heren",
    timing: "tomorrow",
    date: null,
    afterMin: 960,
    beforeMin: null,
    staffName: null,
    refCode: null,
    phone: null,
    name: "Joni",
    partySize: null,
    bookedFor: "Moeder",
  }),
);
checkTrue("boek-voor: LLM-JSON met bookedFor parseert", llmIntent !== null);
check("boek-voor: LLM bookedFor", llmIntent?.bookedFor, "Moeder");
const afterLlm = applyLlmIntent(freshAiState, llmIntent!, Date.now());
check("boek-voor: applyLlmIntent zet bookedFor", afterLlm.bookedFor, "Moeder");
check("boek-voor: applyLlmIntent zet naam", afterLlm.name, "Joni");
const resetByCategory = applyLlmIntent(
  afterLlm,
  { ...llmIntent!, category: "restaurant", templateId: null, timing: null, date: null, afterMin: null, beforeMin: null, bookedFor: null },
  Date.now(),
);
check("boek-voor: nieuwe categorie wist bookedFor", resetByCategory.bookedFor, null);

// --- 3. Drukte-indicator -------------------------------------------------------------

check("drukte: leeg -> rustig", computeBusyLevel(0, 600, true), { level: "rustig", percent: 0 });
check("drukte: net onder 1/3 -> rustig", computeBusyLevel(199, 600, true).level, "rustig");
check("drukte: precies 1/3 -> normaal", computeBusyLevel(200, 600, true).level, "normaal");
check("drukte: net onder 2/3 -> normaal", computeBusyLevel(399, 600, true).level, "normaal");
check("drukte: precies 2/3 -> druk", computeBusyLevel(400, 600, true).level, "druk");
check("drukte: vol -> druk", computeBusyLevel(700, 600, true), { level: "druk", percent: 1 });
check("drukte: geen capaciteit -> gesloten", computeBusyLevel(0, 0, true), { level: "gesloten", percent: 0 });
check("drukte: vandaag dicht -> gesloten", computeBusyLevel(100, 600, false), { level: "gesloten", percent: 0 });

// --- 4. Omzet per medewerker ---------------------------------------------------------

const staffList = [
  { id: 7, name: "Emma" },
  { id: 8, name: "Lotte" },
];
const b = (over: {
  startsAt: number;
  status?: string;
  noShow?: boolean;
  priceCents?: number | null;
  staffId?: number | null;
  staffName?: string;
}) => ({
  startsAt: over.startsAt,
  status: over.status ?? "confirmed",
  noShow: over.noShow ?? false,
  priceCents: over.priceCents === undefined ? 1000 : over.priceCents,
  staffId: over.staffId ?? null,
  staffName: over.staffName ?? "",
});
// Dag in ms (Brussel, benadering: de test gebruikt vaste middernachten UTC;
// computeRevenueByStaff vergelijkt datumstrings, beide kanten gelijk).
const day = (d: number) => Date.UTC(2026, 11, d, 11, 0, 0);

check(
  "omzet: iedereen 0 zonder boekingen",
  computeRevenueByStaff([], staffList, "2026-12-07", "2026-12-13"),
  [
    { staffId: 7, staffName: "Emma", revenueCents: 0, bookingCount: 0 },
    { staffId: 8, staffName: "Lotte", revenueCents: 0, bookingCount: 0 },
  ],
);
check(
  "omzet: alleen bevestigde niet-no-show tellen mee",
  computeRevenueByStaff(
    [
      b({ startsAt: day(8), staffId: 7, staffName: "Emma", priceCents: 2500 }),
      b({ startsAt: day(8), staffId: 7, staffName: "Emma", priceCents: 1500 }),
      b({ startsAt: day(9), staffId: 8, staffName: "Lotte", priceCents: 3000 }),
      b({ startsAt: day(9), staffId: 8, staffName: "Lotte", priceCents: 5000, status: "cancelled" }),
      b({ startsAt: day(9), staffId: 8, staffName: "Lotte", priceCents: 4000, noShow: true }),
      b({ startsAt: day(9), staffId: 8, staffName: "Lotte", priceCents: null }),
      b({ startsAt: day(20), staffId: 7, staffName: "Emma", priceCents: 9999 }),
    ],
    staffList,
    "2026-12-07",
    "2026-12-13",
  ),
  [
    { staffId: 7, staffName: "Emma", revenueCents: 4000, bookingCount: 2 },
    { staffId: 8, staffName: "Lotte", revenueCents: 3000, bookingCount: 2 },
  ],
);
check(
  "omzet: boeking zonder medewerker -> Niet toegewezen",
  computeRevenueByStaff(
    [b({ startsAt: day(8), staffId: null, priceCents: 1200 })],
    staffList,
    "2026-12-07",
    "2026-12-13",
  ),
  [
    { staffId: null, staffName: "Niet toegewezen", revenueCents: 1200, bookingCount: 1 },
    { staffId: 7, staffName: "Emma", revenueCents: 0, bookingCount: 0 },
    { staffId: 8, staffName: "Lotte", revenueCents: 0, bookingCount: 0 },
  ],
);
check(
  "omzet: verdwenen medewerker onder naam uit boeking",
  computeRevenueByStaff(
    [b({ startsAt: day(8), staffId: 99, staffName: "Piet", priceCents: 2000 })],
    staffList,
    "2026-12-07",
    "2026-12-13",
  ),
  [
    { staffId: 99, staffName: "Piet", revenueCents: 2000, bookingCount: 1 },
    { staffId: 7, staffName: "Emma", revenueCents: 0, bookingCount: 0 },
    { staffId: 8, staffName: "Lotte", revenueCents: 0, bookingCount: 0 },
  ],
);
check(
  "omzet: periodegrenzen zijn inclusief",
  computeRevenueByStaff(
    [
      b({ startsAt: day(7), staffId: 7, staffName: "Emma", priceCents: 100 }),
      b({ startsAt: day(13), staffId: 7, staffName: "Emma", priceCents: 200 }),
      b({ startsAt: day(6), staffId: 7, staffName: "Emma", priceCents: 999 }),
      b({ startsAt: day(14), staffId: 7, staffName: "Emma", priceCents: 999 }),
    ],
    staffList,
    "2026-12-07",
    "2026-12-13",
  ),
  [
    { staffId: 7, staffName: "Emma", revenueCents: 300, bookingCount: 2 },
    { staffId: 8, staffName: "Lotte", revenueCents: 0, bookingCount: 0 },
  ],
);

// --- 5. Regressies batch 1–5 en chat -------------------------------------------------

check("tijd: na 16 uur", parseTimeWindow("ik kan elke dag na 16 uur"), { afterMin: 960, beforeMin: null });
check("tijd: om 16 u", parseTimeWindow("kan ik om 16 u naar de kapper morgen"), { afterMin: 960, beforeMin: null });
check("tijd: tussen 10 en 12 uur", parseTimeWindow("tussen 10 en 12 uur"), { afterMin: 600, beforeMin: 720 });
check("beheer: annuleren", detectManageIntent("ik wil mijn afspraak annuleren"), "cancel");
check("beheer: verzetten", detectManageIntent("kan ik mijn afspraak verzetten naar vrijdag"), "reschedule");
check("wens: graag geen föhn", detectWish("graag geen föhn"), "Geen föhn");
check("party: tafel voor 4", parsePartySize("tafel voor 4 personen"), 4);
check("drukste uren: leeg", computeBusyStats([]), { busyHours: [], busyWeekdays: [] });
check(
  "korting: dinsdag -10%",
  discountedPriceCents(
    2000,
    [{ serviceId: 5, weekday: 2, startDate: "2026-12-01", endDate: "2026-12-31", percent: 10 }],
    5,
    "2026-12-08",
  ),
  1800,
);
const csv = buildBookingsCsv([
  {
    date: "2026-12-10",
    time: "16:00",
    customerName: "Jan",
    customerPhone: "0470123456",
    serviceLabel: "Knippen — heren",
    staffName: "Emma",
    priceCents: 2500,
    status: "Bevestigd",
  },
]);
checkTrue("csv: header klopt", csv.startsWith("Datum;Tijd;Klant;Telefoon;Dienst;Medewerker;Prijs (EUR);Status"));
check("chat: venster blijft bewaard", keywordExtract(
  [{ role: "user", content: "ik wil naar de kapper en ik kan elke dag na 16 uur" }],
  freshAiState,
).afterMin, 960);

// --- Uitslag ---------------------------------------------------------------------------
console.log(`\nBatch 6: ${passed} geslaagd, ${failed} mislukt.`);
if (failures.length > 0) {
  console.log("Mislukt:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
