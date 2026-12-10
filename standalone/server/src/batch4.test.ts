// Batch 4 checks — draaien met `npx tsx server/src/batch4.test.ts`.
// Geen database nodig: alleen pure functies (boekingslink, QR,
// tafelgrootte, medewerkervakantie via slotsFor, naamzoeken) plus
// regressies op batch 1–3 en de chat. DB-afhankelijke acties
// (getBusinessBySlug, rebookBooking, add/removeStaffVacation,
// bookSlot met partySize) worden morgenochtend live geverifieerd op
// Railway. Dit bestand zit NIET in de server-build (uitgesloten in
// server/tsconfig.json).
import QRCode from "qrcode";
import {
  addWeeksToMs,
  applyLlmIntent,
  buildBookingsCsv,
  detectManageIntent,
  discountedPriceCents,
  freshAiState,
  isQuietCustomer,
  keywordExtract,
  matchesNameQuery,
  parsePartySize,
  parseTimeWindow,
  partySizeError,
  targetFromText,
  validatePhotoDataUri,
} from "./actions";
import { brusselsToMs, closureToBlockedSpan, slotsFor, weekdayOf } from "./engine";
import { bookingLinkFor, bookingSlugFromUrl } from "../../client/src/lib";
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

// --- 1. Eigen boekingslink -------------------------------------------------------
const ORIGIN = "https://boekingsapp-production.up.railway.app";
check(
  "link: stabiele vorm met slug",
  bookingLinkFor(ORIGIN, "voorbeeld-kapper-lokeren"),
  "https://boekingsapp-production.up.railway.app/?zaak=voorbeeld-kapper-lokeren",
);
check(
  "link: trailing slash in origin wordt genegeerd",
  bookingLinkFor(`${ORIGIN}/`, "voorbeeld-restaurant-gent"),
  "https://boekingsapp-production.up.railway.app/?zaak=voorbeeld-restaurant-gent",
);
checkTrue(
  "link: zelfde zaak geeft altijd dezelfde link",
  bookingLinkFor(ORIGIN, "voorbeeld-kapper-lokeren") === bookingLinkFor(ORIGIN, "voorbeeld-kapper-lokeren"),
);
checkTrue(
  "link: andere zaak geeft een andere link",
  bookingLinkFor(ORIGIN, "voorbeeld-kapper-lokeren") !== bookingLinkFor(ORIGIN, "voorbeeld-kapper-aalst"),
);

// bookingSlugFromUrl leest window.location — stub voor Node.
(globalThis as unknown as { window: { location: { search: string } } }).window = {
  location: { search: "?zaak=voorbeeld-kapper-lokeren" },
};
check("link: slug uit URL", bookingSlugFromUrl(), "voorbeeld-kapper-lokeren");
(globalThis as unknown as { window: { location: { search: string } } }).window = {
  location: { search: "" },
};
check("link: geen zaak-parameter geeft null", bookingSlugFromUrl(), null);

// --- 1b. QR-code (lokaal gegenereerd, geen externe dienst) ------------------------
const link = bookingLinkFor(ORIGIN, "voorbeeld-kapper-lokeren");
const qr = await QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 2, width: 512 });
checkTrue("qr: data-URL met PNG-prefix", qr.startsWith("data:image/png;base64,"));
const qrBytes = Buffer.from(qr.slice("data:image/png;base64,".length), "base64");
checkTrue(
  "qr: geldige PNG (magic bytes)",
  qrBytes[0] === 0x89 && qrBytes[1] === 0x50 && qrBytes[2] === 0x4e && qrBytes[3] === 0x47,
);
checkTrue("qr: niet-lege afbeelding", qrBytes.length > 1000);
const qrOther = await QRCode.toDataURL(bookingLinkFor(ORIGIN, "voorbeeld-restaurant-gent"));
checkTrue("qr: andere link geeft een andere QR-code", qr !== qrOther);

// --- 2. Tafelgrootte --------------------------------------------------------------
// Minimale BusinessRow voor partySizeError (alleen maxPartySize en
// phone worden gelezen).
const fakeBiz = { maxPartySize: 8, phone: "09 123 45 67" } as never;
check("tafel: 4 personen is ok", partySizeError(fakeBiz, 4), null);
check("tafel: exact het maximum is ok", partySizeError(fakeBiz, 8), null);
checkTrue(
  "tafel: 9 personen geeft nette melding met maximum en bellen",
  (() => {
    const err = partySizeError(fakeBiz, 9);
    return err !== null && err.includes("8") && /bel/i.test(err);
  })(),
);
check("tafel: geen aantal is ok", partySizeError(fakeBiz, null), null);
check("tafel: ongedefinieerd is ok", partySizeError(fakeBiz, undefined), null);
const fakeBizNoPhone = { maxPartySize: 8, phone: null } as never;
checkTrue(
  "tafel: zonder telefoonnummer toch een nette melding",
  (() => {
    const err = partySizeError(fakeBizNoPhone, 10);
    return err !== null && err.includes("8");
  })(),
);

check("parsePartySize: tafel voor 4 personen", parsePartySize("tafel voor 4 personen"), 4);
check("parsePartySize: met 2 personen", parsePartySize("met 2 personen"), 2);
check("parsePartySize: voor 6 personen", parsePartySize("voor 6 personen"), 6);
check("parsePartySize: geen aantal", parsePartySize("ik wil graag een tafel"), null);
check("parsePartySize: 0 personen telt niet", parsePartySize("tafel voor 0 personen"), null);
check("parsePartySize: 60 personen is te veel", parsePartySize("tafel voor 60 personen"), null);

// Chat: aantal personen wordt meegenomen en overschreven per beurt.
const chatParty = keywordExtract(
  [{ role: "user", content: "ik wil morgen naar het restaurant, tafel voor 4 personen" }],
  freshAiState,
);
check("chat: partySize uit bericht", chatParty.partySize, 4);
check("chat: categorie restaurant uit bericht", chatParty.category, "restaurant");
check("chat: timing morgen uit bericht", chatParty.timing, "tomorrow");
const chatParty2 = keywordExtract(
  [
    { role: "user", content: "ik wil morgen naar het restaurant, tafel voor 4 personen" },
    { role: "user", content: "toch maar met 2 personen" },
  ],
  freshAiState,
);
check("chat: nieuw aantal overschrijft oud aantal", chatParty2.partySize, 2);

// LLM-overlay: partySize uit de intentie, en reset bij categoriewissel.
const llmParty = applyLlmIntent(
  freshAiState,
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
    partySize: 5,
  },
  Date.now(),
);
check("llm: partySize uit intentie", llmParty.partySize, 5);
const llmReset = applyLlmIntent(
  { ...freshAiState, partySize: 5, category: "restaurant", templateId: "diner" },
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
check("llm: categoriewissel wist partySize", llmReset.partySize, null);
const llmParsed = llmIntentSchema.safeParse({
  intent: "book",
  category: "restaurant",
  templateId: "diner",
  timing: "tomorrow",
  date: null,
  afterMin: null,
  beforeMin: null,
  staffName: null,
  refCode: null,
  phone: null,
  name: null,
  partySize: 4,
});
checkTrue("llm: schema accepteert partySize", llmParsed.success && llmParsed.data.partySize === 4);

// --- 3. Vakantie per medewerker ----------------------------------------------------
// Een vakantie wordt één geblokkeerd tijdvak van 00:00 tot 24:00, net
// als een sluitingsdag van een zaak (einddatum inclusief).
const vacSpan = closureToBlockedSpan("2026-12-10", "2026-12-11");
check("vakantie: start is 10 dec 00:00", vacSpan.startsAtMs, brusselsToMs("2026-12-10", 0));
check("vakantie: einde is 12 dec 00:00 (einddatum inclusief)", vacSpan.endsAtMs, brusselsToMs("2026-12-12", 0));

// Slotzoektocht: Emma heeft vakantie op 10–11 dec, Lotte niet.
const nowMs = brusselsToMs("2026-12-09", 8 * 60); // wo 9 dec 2026, 08:00
const windows = new Map<number, { openMin: number; closeMin: number; breakStartMin: number | null; breakEndMin: number | null }[]>();
for (let wd = 0; wd < 7; wd++) {
  windows.set(wd, [{ openMin: 9 * 60, closeMin: 17 * 60, breakStartMin: null, breakEndMin: null }]);
}
const bizData = {
  id: 1,
  seats: 1,
  bufferMin: 0,
  windowsByWeekday: windows,
  staff: [
    { id: 1, name: "Emma", blocks: [vacSpan], bookings: [] },
    { id: 2, name: "Lotte", blocks: [], bookings: [] },
  ],
};
const slotsVacDay = slotsFor(bizData, 30, "2026-12-10", [], [], nowMs);
checkTrue("vakantie: er zijn slots op de vakantiedag", slotsVacDay.length > 0);
checkTrue(
  "vakantie: alleen Lotte is vrij op de vakantiedag",
  slotsVacDay.every((s) => s.freeSeats === 1 && s.staffId === 2 && s.staffName === "Lotte"),
);
const slotsEmmaVacDay = slotsFor(bizData, 30, "2026-12-10", [], [], nowMs, 1);
checkTrue(
  "vakantie: Emma heeft geen enkel vrij slot op haar vakantiedag",
  slotsEmmaVacDay.length > 0 && slotsEmmaVacDay.every((s) => s.freeSeats === 0),
);
const slotsOtherDay = slotsFor(bizData, 30, "2026-12-12", [], [], nowMs);
checkTrue(
  "vakantie: op een andere dag zijn beide medewerkers vrij",
  slotsOtherDay.length > 0 && slotsOtherDay.every((s) => s.freeSeats === 2),
);
check("vakantie: 10 dec 2026 is een donderdag", weekdayOf("2026-12-10"), 4);

// --- 4. Zoeken op naam --------------------------------------------------------------
checkTrue("naam: deelnaam vindt zaak", matchesNameQuery("Kapsalon Voorbeeld", "Voorbeeld"));
checkTrue("naam: kleine letters", matchesNameQuery("Kapsalon Voorbeeld", "voorbeeld"));
checkTrue("naam: hoofdletters", matchesNameQuery("Kapsalon Voorbeeld", "VOORBEELD"));
checkTrue("naam: één tikfout wordt vergeven", matchesNameQuery("Kapsalon Voorbeeld", "Voorbeel"));
checkTrue("naam: 'Salon' als deeltekst", matchesNameQuery("Kapsalon Voorbeeld", "Salon"));
checkTrue("naam: accenten worden genegeerd", matchesNameQuery("Café Voorbeeld", "cafe"));
check("naam: 'Kapper' is geen deel van 'Kapsalon Voorbeeld'", matchesNameQuery("Kapsalon Voorbeeld", "Kapper"), false);
check(
  "naam: twee woorden waarvan één ontbreekt vindt niets",
  matchesNameQuery("Kapsalon Voorbeeld", "Voorbeeld Kapper"),
  false,
);
check("naam: lege zoekopdracht vindt alles", matchesNameQuery("Kapsalon Voorbeeld", ""), true);
checkTrue("naam: ander voorbeeldbedrijf", matchesNameQuery("Restaurant Voorbeeld", "voorbeeld"));

// --- Regressies ----------------------------------------------------------------------
// Tijdherkenning (chat, batch 0): "na 16 uur", "om 16 u", "voor 12 uur",
// "tussen 10 en 12 uur".
check("tijd: na 16 uur", parseTimeWindow("na 16 uur"), { afterMin: 960, beforeMin: null });
check("tijd: om 16 u", parseTimeWindow("om 16 u"), { afterMin: 960, beforeMin: null });
check("tijd: om 16:00", parseTimeWindow("om 16:00"), { afterMin: 960, beforeMin: null });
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
const broer2 = keywordExtract(
  [{ role: "user", content: "ik wil naar de kapper en ik kan elke dag na 16 uur" }],
  freshAiState,
);
check("broer2: na 16 uur zonder 'zo snel mogelijk'", broer2.afterMin, 960);
const om16Turn1 = keywordExtract(
  [{ role: "user", content: "Kan ik om 16 u naar de kapper morgen" }],
  freshAiState,
);
check("om16: om 16 u wordt herkend (beurt 1)", om16Turn1.afterMin, 960);
check("om16: morgen wordt herkend (beurt 1)", om16Turn1.timing, "tomorrow");
// Beurt 2 ("Knippen — heren") noemt geen tijd meer: het venster uit
// beurt 1 moet bewaard blijven via de chat-status die de client meestuurt.
const om16Turn2 = keywordExtract(
  [
    { role: "user", content: "Kan ik om 16 u naar de kapper morgen" },
    { role: "assistant", content: "Wat moet de kapper voor je doen?" },
    { role: "user", content: "Knippen — heren" },
  ],
  om16Turn1,
);
check("om16: venster blijft bewaard over beurten heen", om16Turn2.afterMin, 960);
check("om16: timing blijft bewaard over beurten heen", om16Turn2.timing, "tomorrow");

// Chat-beheer (batch 1): annuleren / verzetten, doel uit één bericht.
// detectManageIntent en targetFromText doen dit werk; keywordExtract
// zelf zet geen beheer-intent.
check("beheer: annuleren herkend", detectManageIntent("annuleer mijn boeking"), "cancel");
check("beheer: 'annuleren' met stam annul- herkend", detectManageIntent("ik wil mijn afspraak annuleren"), "cancel");
check("beheer: verzetten herkend", detectManageIntent("verzet mijn afspraak naar morgen 16 uur"), "reschedule");
const rescheduleTarget = targetFromText("verzet mijn afspraak naar morgen 16 uur", nowMs);
check("beheer: verzetdoel morgen", rescheduleTarget.onlyDateStr, "2026-12-10");
check("beheer: verzetdoel 16 uur", rescheduleTarget.afterMin, 960);

// Chat-upgrades: medewerker kiezen, datums, typfouten/synoniemen.
const staff = keywordExtract([{ role: "user", content: "ik wil naar de kapper bij Emma" }], freshAiState);
check("chat: medewerker Emma herkend", staff.staffNameHint, "emma");
const overmorgen = keywordExtract([{ role: "user", content: "ik wil overmorgen naar de kapper" }], freshAiState);
check("chat: overmorgen", overmorgen.timing, "day_after_tomorrow");
const weekend = keywordExtract([{ role: "user", content: "ik wil dit weekend naar de kapper" }], freshAiState);
check("chat: dit weekend", weekend.timing, "weekend");
const typo = keywordExtract([{ role: "user", content: "ik wil naar de kappr" }], freshAiState);
check("chat: typfout 'kappr' vindt kapper", typo.category, "kapper");
const coiffeur = keywordExtract([{ role: "user", content: "ik zoek een coiffeur" }], freshAiState);
check("chat: synoniem 'coiffeur' vindt kapper", coiffeur.category, "kapper");

// Kortingen (batch 3): hoogste percentage wint, verlopen actie doet niets.
const promo = { serviceId: null, weekday: 2, startDate: "2026-12-01", endDate: "2026-12-31", percent: 10 };
check("korting: dinsdag −10% op €20", discountedPriceCents(2000, [promo], 5, "2026-12-08"), 1800);
check("korting: woensdag geen korting", discountedPriceCents(2000, [promo], 5, "2026-12-09"), 2000);
check("korting: verlopen actie doet niets", discountedPriceCents(2000, [promo], 5, "2027-01-05"), 2000);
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
checkContains("csv: puntkomma in naam wordt geëscaped", csv, '"Jan; ""Janssen"""');
checkContains("csv: prijs met komma-decimaal", csv, "25,00");

// Foto's (batch 3): data-URI-validatie.
check("foto: geldige data-URI is ok", validatePhotoDataUri("data:image/jpeg;base64,/9j/abc"), null);
checkTrue(
  "foto: te lange data-URI wordt geweigerd",
  validatePhotoDataUri(`data:image/jpeg;base64,${"a".repeat(1_400_001)}`) !== null,
);
checkTrue("foto: geen afbeelding wordt geweigerd", validatePhotoDataUri("data:text/plain;base64,abc") !== null);

// Stille klanten (batch 2): 6 weken zonder boeking, geen komende boeking.
checkTrue(
  "stil: 7 weken geleden, geen komende boeking",
  isQuietCustomer(nowMs - 7 * 7 * 24 * 3600_000, false, nowMs),
);
check("stil: 2 weken geleden is niet stil", isQuietCustomer(nowMs - 2 * 7 * 24 * 3600_000, false, nowMs), false);
check("stil: komende boeking is niet stil", isQuietCustomer(nowMs - 7 * 7 * 24 * 3600_000, true, nowMs), false);
check("stil: nooit geboekt is niet stil", isQuietCustomer(0, false, nowMs), false);

// Terugkerende reeksen (batch 2): wandklok blijft gelijk over zomer/wintertijd.
// 19 okt 2026 10:00 Brussels (zomertijd) + 1 week = 26 okt 10:00 (wintertijd,
// wissel op 25 okt). Een naïeve optelling in milliseconden zou 09:00 geven.
const beforeDst = brusselsToMs("2026-10-19", 10 * 60);
check("terugkerend: +1 week over de wintertijdwissel houdt 10:00 aan", addWeeksToMs(beforeDst, 1), brusselsToMs("2026-10-26", 10 * 60));

// --- Resultaat -------------------------------------------------------------------------
console.log(`\nBatch 4 checks: ${passed} geslaagd, ${failed} mislukt.`);
if (failures.length > 0) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log("Alles groen.");
