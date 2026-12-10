// Batch 5 checks — draaien met `npx tsx server/src/batch5.test.ts`.
// Geen database nodig: alleen pure functies (Belgische feestdagen,
// drukste uren/dagen, wensen, kleurvalidatie, no-show-regel) plus
// regressies op batch 1–4 en de chat. DB-afhankelijke acties
// (getStats, getBusinessDashboard, setCustomerNoShowFlag,
// updateBusinessProfile met kleur/logo/feestdagen, bookSlot/bookEarliest
// met wens, migratie 0008) worden morgenochtend live geverifieerd op
// Railway. Dit bestand zit NIET in de server-build (uitgesloten in
// server/tsconfig.json).
import {
  applyLlmIntent,
  buildBookingsCsv,
  canFlagNoShow,
  computeBusyStats,
  detectManageIntent,
  detectWish,
  discountedPriceCents,
  freshAiState,
  isQuietCustomer,
  keywordExtract,
  matchesNameQuery,
  NO_SHOW_FLAG_MIN,
  parsePartySize,
  parseTimeWindow,
  partySizeError,
  validateAccentColor,
  validatePhotoDataUri,
} from "./actions";
import { belgianHolidays, brusselsToMs, closureToBlockedSpan, easterSundayDate, slotsFor, upcomingBelgianHolidays, weekdayOf } from "./engine";
import { accentTextColor } from "../../client/src/lib";
import { llmIntentSchema } from "./llm";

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

function checkContains(name: string, text: string, needle: string): void {
  const ok = text.includes(needle);
  if (ok) {
    passed++;
  } else {
    failed++;
    failures.push(`${name}: "${text}" bevat geen "${needle}"`);
  }
}

// --- 1. Belgische feestdagen -------------------------------------------------------
// Paaszondag (computus): 2025 = 20 april, 2026 = 5 april, 2027 = 28 maart.
check("pasen: 2025", easterSundayDate(2025), { y: 2025, mo: 4, d: 20 });
check("pasen: 2026", easterSundayDate(2026), { y: 2026, mo: 4, d: 5 });
check("pasen: 2027", easterSundayDate(2027), { y: 2027, mo: 3, d: 28 });

// 2026: 10 wettelijke feestdagen, gesorteerd, met de juiste beweeglijke data
// (Paasmaandag 6 apr, Hemelvaart 14 mei, Pinkstermaandag 25 mei).
const feest2026 = belgianHolidays(2026);
check("feestdagen: 10 dagen in 2026", feest2026.length, 10);
check(
  "feestdagen: datums 2026",
  feest2026.map((h) => h.date),
  [
    "2026-01-01",
    "2026-04-06",
    "2026-05-01",
    "2026-05-14",
    "2026-05-25",
    "2026-07-21",
    "2026-08-15",
    "2026-11-01",
    "2026-11-11",
    "2026-12-25",
  ],
);
check(
  "feestdagen: labels 2026",
  feest2026.map((h) => h.label),
  [
    "Nieuwjaar",
    "Paasmaandag",
    "Dag van de Arbeid",
    "O.L.H. Hemelvaart",
    "Pinkstermaandag",
    "Nationale feestdag",
    "O.L.V. Hemelvaart",
    "Allerheiligen",
    "Wapenstilstand",
    "Kerstmis",
  ],
);
check("feestdagen: 2027 telt ook 10", belgianHolidays(2027).length, 10);
check(
  "feestdagen: Paasmaandag 2027 is 29 maart",
  belgianHolidays(2027).find((h) => h.label === "Paasmaandag")?.date,
  "2027-03-29",
);

// Eerstvolgende feestdagen vanaf 10 dec 2026: Kerstmis, dan Nieuwjaar,
// dan Paasmaandag 2027 (kijkt over de jaarwisseling heen).
check(
  "feestdagen: eerstvolgende vanaf 10 dec 2026",
  upcomingBelgianHolidays("2026-12-10", 3),
  [
    { date: "2026-12-25", label: "Kerstmis" },
    { date: "2027-01-01", label: "Nieuwjaar" },
    { date: "2027-03-29", label: "Paasmaandag" },
  ],
);
check(
  "feestdagen: vanaf Kerstmis zelf is die dag inbegrepen",
  upcomingBelgianHolidays("2026-12-25", 1),
  [{ date: "2026-12-25", label: "Kerstmis" }],
);

// Een feestdag gedraagt zich als een sluitingsdag: alle slots op
// 25 december 2026 (vrijdag) zijn bezet, de dag erna niet.
const nowMs = brusselsToMs("2026-12-24", 8 * 60); // do 24 dec 2026, 08:00
const windows = new Map<number, { openMin: number; closeMin: number; breakStartMin: number | null; breakEndMin: number | null }[]>();
for (let wd = 0; wd < 7; wd++) {
  windows.set(wd, [{ openMin: 9 * 60, closeMin: 17 * 60, breakStartMin: null, breakEndMin: null }]);
}
const bizData = {
  id: 1,
  seats: 1,
  bufferMin: 0,
  windowsByWeekday: windows,
  staff: [{ id: 1, name: "Emma", blocks: [], bookings: [] }],
};
const kerstSpan = closureToBlockedSpan("2026-12-25", "2026-12-25");
const slotsKerst = slotsFor(bizData, 30, "2026-12-25", [], [kerstSpan], nowMs);
checkTrue(
  "feestdag: geen enkel vrij slot op Kerstmis als de feestdag dicht is",
  slotsKerst.length > 0 && slotsKerst.every((s) => s.freeSeats === 0),
);
const slotsKerstOpen = slotsFor(bizData, 30, "2026-12-25", [], [], nowMs);
checkTrue(
  "feestdag: uitzetten (geen blokkade) opent Kerstmis weer",
  slotsKerstOpen.length > 0 && slotsKerstOpen.every((s) => s.freeSeats === 1),
);
const slotsDagErna = slotsFor(bizData, 30, "2026-12-26", [], [kerstSpan], nowMs);
checkTrue(
  "feestdag: gewone dag na Kerstmis is onaangetast",
  slotsDagErna.length > 0 && slotsDagErna.every((s) => s.freeSeats === 1),
);
check("feestdag: 25 dec 2026 is een vrijdag", weekdayOf("2026-12-25"), 5);

// --- 2. Drukste uren en dagen -------------------------------------------------------
check("drukte: lege zaak geeft lege lijsten (geen crash)", computeBusyStats([]), {
  busyHours: [],
  busyWeekdays: [],
});
const drukte = computeBusyStats([
  { startsAt: brusselsToMs("2026-12-10", 10 * 60), status: "confirmed", noShow: false },
  { startsAt: brusselsToMs("2026-12-10", 10 * 60 + 30), status: "confirmed", noShow: false },
  { startsAt: brusselsToMs("2026-12-10", 16 * 60), status: "confirmed", noShow: false },
  { startsAt: brusselsToMs("2026-12-10", 16 * 60), status: "confirmed", noShow: true },
  { startsAt: brusselsToMs("2026-12-11", 10 * 60), status: "confirmed", noShow: false },
  { startsAt: brusselsToMs("2026-12-10", 10 * 60), status: "cancelled", noShow: false },
]);
check("drukte: drukste uren", drukte.busyHours, [
  { hour: 10, count: 3 },
  { hour: 16, count: 2 },
]);
check("drukte: drukste dagen (do 10 dec = 4, vr 11 dec = 5)", drukte.busyWeekdays, [
  { weekday: 4, count: 4 },
  { weekday: 5, count: 1 },
]);
checkTrue(
  "drukte: geannuleerde boeking telt niet mee",
  computeBusyStats([{ startsAt: brusselsToMs("2026-12-10", 10 * 60), status: "cancelled", noShow: false }]).busyHours.length === 0,
);
check(
  "drukte: no-show telt wel mee (slot was bezet)",
  computeBusyStats([{ startsAt: brusselsToMs("2026-12-10", 10 * 60), status: "confirmed", noShow: true }]).busyHours,
  [{ hour: 10, count: 1 }],
);
check(
  "drukte: bij gelijke aantallen eerst het vroegste uur",
  computeBusyStats([
    { startsAt: brusselsToMs("2026-12-10", 16 * 60), status: "confirmed", noShow: false },
    { startsAt: brusselsToMs("2026-12-10", 9 * 60), status: "confirmed", noShow: false },
  ]).busyHours,
  [
    { hour: 9, count: 1 },
    { hour: 16, count: 1 },
  ],
);

// --- 3. Wensen bij de boeking --------------------------------------------------------
// detectWish krijgt genormaliseerde tekst (kleine letters, geen accenten),
// net als in keywordExtract.
check("wens: graag geen föhn", detectWish("ik wil graag geen fohn"), "Geen fohn");
check("wens: liever geen föhn", detectWish("liever geen fohn alsjeblieft"), "Geen fohn alsjeblieft");
check("wens: allergie", detectWish("allergie voor amandelolie"), "Voor amandelolie");
check("wens: mijn wens is …", detectWish("mijn wens is geen muziek"), "Geen muziek");
check("wens: wens met dubbele punt", detectWish("wens: graag een raamplaats"), "Graag een raamplaats");
check("wens: punt op het einde wordt weggehaald", detectWish("graag geen fohn."), "Geen fohn");
check("wens: zonder wens geen wens", detectWish("ik wil morgen knippen"), null);
check("wens: lege zin", detectWish(""), null);
check(
  "wens: te lange wens wordt afgekapt op 200 tekens",
  detectWish(`graag geen ${"x".repeat(300)}`)?.length,
  200,
);
const metWens = keywordExtract(
  [{ role: "user", content: "ik wil morgen knippen, graag geen föhn" }],
  freshAiState,
);
check("wens: chat bewaart de wens in de state", metWens.wish, "Geen fohn");
check("wens: categorie blijft kapper", metWens.category, "kapper");
check("wens: lege state heeft geen wens", freshAiState.wish, null);
// Een categoriewissel wist de wens (nieuw verzoek); dezelfde categorie behoudt hem.
const llmWensReset = applyLlmIntent(
  { ...freshAiState, wish: "Geen fohn", category: "kapper", templateId: "knippen-heren" },
  {
    intent: "book",
    category: "restaurant",
    templateId: "diner",
    timing: null,
    date: null,
    afterMin: null,
    beforeMin: null,
    staffName: null,
    refCode: null,
    phone: null,
    name: null,
    partySize: null,
  },
  Date.now(),
);
check("wens: categoriewissel wist de wens", llmWensReset.wish, null);
const llmWensKeep = applyLlmIntent(
  { ...freshAiState, wish: "Geen fohn", category: "kapper", templateId: "knippen-heren" },
  {
    intent: "book",
    category: "kapper",
    templateId: "knippen-heren",
    timing: null,
    date: null,
    afterMin: null,
    beforeMin: null,
    staffName: null,
    refCode: null,
    phone: null,
    name: null,
    partySize: null,
  },
  Date.now(),
);
check("wens: zelfde categorie behoudt de wens", llmWensKeep.wish, "Geen fohn");
checkTrue("llm: schema accepteert nog steeds een boeking", llmIntentSchema.safeParse({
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
  name: null,
  partySize: null,
}).success);

// --- 4. Eigen kleur en logo ----------------------------------------------------------
check("kleur: null is ok (standaardkleur)", validateAccentColor(null), null);
check("kleur: leeg is ok (standaardkleur)", validateAccentColor(""), null);
check("kleur: geldige hexkleur is ok", validateAccentColor("#17573a"), null);
check("kleur: hoofdletters zijn ok", validateAccentColor("#FF5733"), null);
check("kleur: spaties rondom zijn ok", validateAccentColor("  #17573a  "), null);
checkTrue("kleur: zonder # wordt geweigerd", validateAccentColor("17573a") !== null);
checkTrue("kleur: te kort wordt geweigerd", validateAccentColor("#12345") !== null);
checkTrue("kleur: geen hex wordt geweigerd", validateAccentColor("#GGGGGG") !== null);
checkTrue("kleur: naam in plaats van hex wordt geweigerd", validateAccentColor("groen") !== null);
// Leesbare tekstkleur op de accentkleur (luminantie): wit op donker,
// bijna-zwart op licht, wit bij een ongeldige kleur (terugval).
check("kleur: witte tekst op donkergroen", accentTextColor("#17573a"), "#ffffff");
check("kleur: witte tekst op zwart", accentTextColor("#000000"), "#ffffff");
check("kleur: donkere tekst op lichtgeel", accentTextColor("#f5e6a3"), "#1a1a1a");
check("kleur: donkere tekst op wit", accentTextColor("#ffffff"), "#1a1a1a");
check("kleur: ongeldige kleur valt terug op witte tekst", accentTextColor("ongeldig"), "#ffffff");
// Logo: dezelfde data-URI-validatie als de foto's uit batch 3.
check("logo: geldige data-URI is ok", validatePhotoDataUri("data:image/png;base64,iVBORw0KGgo="), null);
checkTrue("logo: geen afbeelding wordt geweigerd", validatePhotoDataUri("data:text/plain;base64,abc") !== null);

// --- 5. No-show-beleid ---------------------------------------------------------------
check("no-show: drempel is 2", NO_SHOW_FLAG_MIN, 2);
check("no-show: 0× mag niet gemarkeerd worden", canFlagNoShow(0), false);
check("no-show: 1× mag niet gemarkeerd worden", canFlagNoShow(1), false);
check("no-show: 2× mag gemarkeerd worden", canFlagNoShow(2), true);
check("no-show: 5× mag gemarkeerd worden", canFlagNoShow(5), true);

// --- Regressies ----------------------------------------------------------------------
// Tijdherkenning (chat, batch 0): "na 16 uur", "om 16 u".
check("tijd: na 16 uur", parseTimeWindow("na 16 uur"), { afterMin: 960, beforeMin: null });
check("tijd: om 16 u", parseTimeWindow("om 16 u"), { afterMin: 960, beforeMin: null });
check("tijd: voor 12 uur", parseTimeWindow("voor 12 uur"), { afterMin: null, beforeMin: 720 });
check("tijd: tussen 10 en 12 uur", parseTimeWindow("tussen 10 en 12 uur"), { afterMin: 600, beforeMin: 720 });

// Zin van Joni's broer, beide varianten.
const broer = keywordExtract(
  [{ role: "user", content: "ik wil zo snel mogelijk naar de kapper en ik kan elke dag na 16 uur" }],
  freshAiState,
);
check("broer: categorie kapper", broer.category, "kapper");
check("broer: timing zo snel mogelijk", broer.timing, "asap");
check("broer: na 16 uur", broer.afterMin, 960);

// Chat-beheer (batch 1): annuleren / verzetten.
check("beheer: annuleren herkend", detectManageIntent("annuleer mijn boeking"), "cancel");
check("beheer: 'annuleren' met stam annul- herkend", detectManageIntent("ik wil mijn afspraak annuleren"), "cancel");
check("beheer: verzetten herkend", detectManageIntent("verzet mijn afspraak naar morgen 16 uur"), "reschedule");

// Chat-upgrades: medewerker kiezen, datums, typfouten/synoniemen.
const staff = keywordExtract([{ role: "user", content: "ik wil naar de kapper bij Emma" }], freshAiState);
check("chat: medewerker Emma herkend", staff.staffNameHint, "emma");
const overmorgen = keywordExtract([{ role: "user", content: "ik wil overmorgen naar de kapper" }], freshAiState);
check("chat: overmorgen", overmorgen.timing, "day_after_tomorrow");
const typo = keywordExtract([{ role: "user", content: "ik wil naar de kappr" }], freshAiState);
check("chat: typfout 'kappr' vindt kapper", typo.category, "kapper");

// Tafel voor X personen (batch 4).
check("party: 'tafel voor 4' wordt herkend", parsePartySize("tafel voor 4 personen"), 4);
check("party: geen aantal is null", parsePartySize("ik wil eten"), null);
checkTrue(
  "party: 12 personen boven het maximum wordt geweigerd",
  partySizeError({ maxPartySize: 8 } as never, 12) !== null,
);
check("party: 4 personen binnen het maximum is ok", partySizeError({ maxPartySize: 8 } as never, 4), null);

// Zoeken op naam (batch 4).
checkTrue("naam: deelnaam vindt zaak", matchesNameQuery("Kapsalon Voorbeeld", "Voorbeeld"));
checkTrue("naam: één tikfout wordt vergeven", matchesNameQuery("Kapsalon Voorbeeld", "Voorbeel"));
checkTrue("naam: accenten worden genegeerd", matchesNameQuery("Café Voorbeeld", "cafe"));

// Stille klanten (batch 2): geen bevestigde boeking in 6 weken en geen
// komende boeking = stil. Gisteren geboekt = niet stil.
checkTrue(
  "stil: klant zonder boeking in 6 weken is stil",
  isQuietCustomer(Date.now() - 50 * 24 * 60 * 60 * 1000, false, Date.now()),
);
check(
  "stil: gisteren geboekt is niet stil",
  isQuietCustomer(Date.now() - 24 * 60 * 60 * 1000, false, Date.now()),
  false,
);

// Kortingen (batch 3): hoogste percentage wint, verlopen actie doet niets.
const promo = { serviceId: null, weekday: 2, startDate: "2026-12-01", endDate: "2026-12-31", percent: 10 };
check("korting: dinsdag −10% op €20", discountedPriceCents(2000, [promo], 5, "2026-12-08"), 1800);
check("korting: woensdag geen korting", discountedPriceCents(2000, [promo], 5, "2026-12-09"), 2000);
check(
  "korting: hoogste percentage wint",
  discountedPriceCents(2000, [promo, { ...promo, weekday: null, percent: 25 }], 5, "2026-12-08"),
  1500,
);

// CSV-export (batch 3): header en escaping.
const csv = buildBookingsCsv([
  {
    date: "2026-12-10",
    time: "16:00",
    customerName: 'Jan; "Janssen"',
    customerPhone: "0470123456",
    serviceLabel: "Knippen — heren",
    staffName: "Emma",
    priceCents: 2500,
    status: "Bevestigd",
  },
]);
checkTrue("csv: header klopt", csv.startsWith("Datum;Tijd;Klant;Telefoon;Dienst;Medewerker;Prijs (EUR);Status"));
checkContains("csv: prijs met komma-decimaal", csv, "25,00");

// --- Uitslag ---------------------------------------------------------------------------
console.log(`\nBatch 5: ${passed} geslaagd, ${failed} mislukt.`);
if (failures.length > 0) {
  console.log("Mislukt:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
