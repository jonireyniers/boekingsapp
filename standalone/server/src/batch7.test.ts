// Batch 7 checks — draaien met `npx tsx server/src/batch7.test.ts`.
// Geen database nodig: alleen pure functies (verzetten naar een andere
// medewerker, interne notitie is een DB-actie, routelink, vaste
// voorkeuren) plus regressies op batch 1–6 en de chat. DB-afhankelijke
// acties (rescheduleBooking met staffId, setBookingNote,
// getBusinessDashboard met internalNote, aiChat met voorkeuren en
// medewerkerwissel, migratie 0010) worden morgenochtend live
// geverifieerd op Railway. Dit bestand zit NIET in de server-build
// (uitgesloten in server/tsconfig.json).
import {
  applyCustomerPreferences,
  applyLlmIntent,
  buildBookingsCsv,
  canStaffDoService,
  computeBusyLevel,
  detectBookedFor,
  detectManageIntent,
  detectWish,
  discountedPriceCents,
  freshAiState,
  keywordExtract,
  packageEligibleStaffIds,
  parseManageStaffHint,
  parsePartySize,
  parseTimeWindow,
} from "./actions";
import { parseLlmIntentJson } from "./llm";
import { routeUrlFor } from "../../client/src/lib";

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

// --- 1. Verzetten naar een andere medewerker: naam herkennen ------------------------

const STAFF = ["Emma", "Lotte"];

check(
  "wissel: naar Emma morgen om 16 uur",
  parseManageStaffHint("verzet mijn afspraak naar Emma morgen om 16 uur", STAFF),
  "emma",
);
check(
  "wissel: verzet naar Lotte",
  parseManageStaffHint("verzet naar Lotte morgen om 16 uur", STAFF),
  "lotte",
);
check(
  "wissel: naar morgen is geen medewerker",
  parseManageStaffHint("verzet mijn afspraak naar morgen om 16 uur", STAFF),
  null,
);
check(
  "wissel: naar vrijdag bij Emma",
  parseManageStaffHint("verzet mijn afspraak naar vrijdag bij Emma", STAFF),
  "emma",
);
check(
  "wissel: onbekende naam is geen medewerker",
  parseManageStaffHint("verzet mijn afspraak naar Jan", STAFF),
  null,
);
check(
  "wissel: geen medewerkers -> null",
  parseManageStaffHint("verzet mijn afspraak naar Emma", []),
  null,
);
check(
  "wissel: kleine letters werken",
  parseManageStaffHint("verzet mijn afspraak naar emma", STAFF),
  "emma",
);
check(
  "wissel: naar de kapper is geen medewerker",
  parseManageStaffHint("verzet mijn afspraak naar de kapper morgen", STAFF),
  null,
);
check(
  "wissel: met Lotte",
  parseManageStaffHint("kan ik mijn afspraak verzetten en dan met Lotte", STAFF),
  "lotte",
);
check(
  "wissel: naam zonder voorzetsel wordt niet geraden",
  parseManageStaffHint("kan Emma het morgen om 16 uur doen", STAFF),
  null,
);

// --- 2. Verzetten naar een andere medewerker: mag de dienst? -------------------------

check("dienst: iedereen mag (null)", canStaffDoService(null, 7), true);
check("dienst: medewerker staat in de lijst", canStaffDoService([7, 8], 7), true);
check("dienst: medewerker staat niet in de lijst", canStaffDoService([7, 8], 9), false);
check("dienst: lege lijst -> niemand", canStaffDoService([], 7), false);

// --- 3. Vaste voorkeuren van de klant -------------------------------------------------

const PREFS = { category: "kapper" as const, templateId: "knippen-heren", staffNameHint: "emma" };

const prefBase = { ...freshAiState, category: "kapper" as const };
const prefFilled = applyCustomerPreferences(prefBase, PREFS);
check("voorkeur: behandeling wordt ingevuld", prefFilled.templateId, "knippen-heren");
check("voorkeur: medewerker wordt ingevuld", prefFilled.staffNameHint, "emma");
check("voorkeur: categorie wordt niet gezet", prefFilled.category, "kapper");

const prefKeepTemplate = applyCustomerPreferences({ ...prefBase, templateId: "kleuren" }, PREFS);
check("voorkeur: eigen behandeling wint", prefKeepTemplate.templateId, "kleuren");
check("voorkeur: medewerker vult wel aan", prefKeepTemplate.staffNameHint, "emma");

const prefKeepStaff = applyCustomerPreferences({ ...prefBase, staffId: 9 }, PREFS);
check("voorkeur: opgeloste medewerker wint", prefKeepStaff.staffId, 9);
check("voorkeur: geen hint bij opgeloste medewerker", prefKeepStaff.staffNameHint, null);

const prefKeepHint = applyCustomerPreferences({ ...prefBase, staffNameHint: "lotte" }, PREFS);
check("voorkeur: eigen medewerkershint wint", prefKeepHint.staffNameHint, "lotte");

check(
  "voorkeur: andere categorie -> niets",
  applyCustomerPreferences(prefBase, { ...PREFS, category: "schoonheid" }),
  prefBase,
);
check(
  "voorkeur: geen categorie gekozen -> niets",
  applyCustomerPreferences(freshAiState, PREFS),
  freshAiState,
);
check("voorkeur: geen voorkeuren -> niets", applyCustomerPreferences(prefBase, null), prefBase);
check(
  "voorkeur: alleen medewerker",
  applyCustomerPreferences(prefBase, { category: "kapper", templateId: null, staffNameHint: "emma" }).staffNameHint,
  "emma",
);
check(
  "voorkeur: alleen medewerker, behandeling blijft leeg",
  applyCustomerPreferences(prefBase, { category: "kapper", templateId: null, staffNameHint: "emma" }).templateId,
  null,
);

// --- 4. Routebeschrijving --------------------------------------------------------------

checkTrue(
  "route: link met adres, postcode en gemeente",
  (routeUrlFor("Kerkstraat 1", "9160", "Lokeren") ?? "").startsWith(
    "https://www.google.com/maps/dir/?api=1&destination=",
  ),
);
check(
  "route: bestemming is het volledige adres",
  routeUrlFor("Kerkstraat 1", "9160", "Lokeren"),
  "https://www.google.com/maps/dir/?api=1&destination=Kerkstraat%201%2C%209160%2C%20Lokeren",
);
checkTrue(
  "route: adres alleen is genoeg",
  (routeUrlFor("Kerkstraat 1") ?? "").includes("Kerkstraat%201"),
);
check("route: geen adres -> geen link", routeUrlFor(""), null);
check("route: alleen spaties -> geen link", routeUrlFor("   "), null);
check("route: zonder postcode/gemeente geen komma's", routeUrlFor("Kerkstraat 1", null, null)?.includes(","), false);

// --- 5. LLM-intentie: verzetten met medewerker -----------------------------------------

const llmReschedule = parseLlmIntentJson(
  JSON.stringify({
    intent: "reschedule",
    category: null,
    templateId: null,
    timing: "tomorrow",
    date: null,
    afterMin: 960,
    beforeMin: null,
    staffName: "Emma",
    refCode: "ABC123",
    phone: null,
    name: null,
    partySize: null,
    bookedFor: null,
  }),
);
checkTrue("wissel-llm: intentie parseert", llmReschedule !== null);
const afterReschedule = applyLlmIntent(freshAiState, llmReschedule!, Date.now());
check("wissel-llm: manage wordt reschedule", afterReschedule.manage, "reschedule");
check("wissel-llm: medewerkershint uit LLM", afterReschedule.staffNameHint, "emma");
check("wissel-llm: verzetdoel wordt bewaard", afterReschedule.manageTarget?.afterMin, 960);
check("wissel-llm: referentiecode wordt bewaard", afterReschedule.refCode, "ABC123");

const withManageStaff = { ...freshAiState, manage: "reschedule" as const, manageStaffId: 5, manageStaffName: "Emma" };
const newManage = applyLlmIntent(
  withManageStaff,
  {
    ...llmReschedule!,
    intent: "cancel",
    timing: null,
    afterMin: null,
    beforeMin: null,
    staffName: null,
    refCode: null,
  },
  Date.now(),
);
check("wissel-llm: nieuwe beheer-intent wist manageStaffId", newManage.manageStaffId, null);
check("wissel-llm: nieuwe beheer-intent wist manageStaffName", newManage.manageStaffName, null);
check("wissel-llm: freshAiState heeft manageStaffId null", freshAiState.manageStaffId, null);

// --- 6. Regressies: tijdherkenning, beheer, chat ---------------------------------------

check("tijd: na 16 uur", parseTimeWindow("ik kan elke dag na 16 uur"), { afterMin: 960, beforeMin: null });
check("tijd: om 16 u", parseTimeWindow("kan ik om 16 u naar de kapper morgen"), { afterMin: 960, beforeMin: null });
check("tijd: tussen 10 en 12 uur", parseTimeWindow("tussen 10 en 12 uur"), { afterMin: 600, beforeMin: 720 });
check("beheer: annuleren", detectManageIntent("ik wil mijn afspraak annuleren"), "cancel");
check("beheer: verzetten", detectManageIntent("kan ik mijn afspraak verzetten naar vrijdag"), "reschedule");
check(
  "chat: venster blijft bewaard",
  keywordExtract([{ role: "user", content: "ik wil naar de kapper en ik kan elke dag na 16 uur" }], freshAiState)
    .afterMin,
  960,
);
check("chat: tafel voor 4", parsePartySize("tafel voor 4 personen"), 4);
check("chat: voor mijn moeder", detectBookedFor("boek een knipbeurt voor mijn moeder"), "Moeder");
check("chat: wens herkend", detectWish("graag geen föhn alsjeblieft"), "Geen föhn alsjeblieft");

// --- 7. Regressies: batch 2–6 ------------------------------------------------------------

check("drukte: leeg -> rustig", computeBusyLevel(0, 600, true), { level: "rustig", percent: 0 });
check("drukte: vol -> druk", computeBusyLevel(700, 600, true), { level: "druk", percent: 1 });
check("drukte: vandaag dicht -> gesloten", computeBusyLevel(100, 600, false), { level: "gesloten", percent: 0 });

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
check("pakket: doorsnede", packageEligibleStaffIds([svc(1), svc(2)], staffData({ 1: [7, 8], 2: [7] })), [7]);
check("pakket: niemand kan alles -> []", packageEligibleStaffIds([svc(1), svc(2)], staffData({ 1: [7], 2: [8] })), []);

check(
  "korting: 10% op dinsdag",
  discountedPriceCents(
    2500,
    [{ serviceId: 5, weekday: 2, startDate: "2026-12-01", endDate: "2026-12-31", percent: 10 }],
    5,
    "2026-12-08",
  ),
  2250,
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
checkTrue(
  "csv: header klopt",
  csv.startsWith("Datum;Tijd;Klant;Telefoon;Dienst;Medewerker;Prijs (EUR);Status"),
);

// --- Uitslag ---------------------------------------------------------------------------

console.log(`\nBatch 7: ${passed} geslaagd, ${failed} mislukt.`);
if (failures.length > 0) {
  console.log("Mislukt:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
