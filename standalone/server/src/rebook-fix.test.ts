// Rebook-fix checks — draaien met `npx tsx server/src/rebook-fix.test.ts`.
// Geen database nodig: findBookingForCustomer wordt getest met een
// stub-database die rijen teruggeeft. De volledige rebookBooking-flow
// (nieuw slot zoeken, insertBooking met nieuwe referentiecode, nette
// fouten bij verdwenen dienst/medewerker) is DB-afhankelijk en wordt
// live geverifieerd op Railway, net als alle DB-acties in eerdere
// batches. Dit bestand zit NIET in de server-build (uitgesloten in
// server/tsconfig.json).
import { findBookingForCustomer } from "./actions";
import type { Db } from "./db";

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

async function checkThrows(name: string, fn: () => Promise<unknown>, expectedMessage: string): Promise<void> {
  try {
    await fn();
    failed++;
    failures.push(`${name}: verwacht fout "${expectedMessage}", maar er kwam geen fout`);
  } catch (err) {
    check(name, (err as Error).message, expectedMessage);
  }
}

/** Stub-database: select().from().where() geeft de meegegeven rijen terug. */
function stubDb(rows: unknown[]): Db {
  return {
    select: () => ({ from: () => ({ where: async () => rows }) }),
  } as unknown as Db;
}

const PHONE = "0470000001";

function bookingRow(status: "confirmed" | "cancelled") {
  return {
    id: 42,
    businessId: 1,
    serviceId: 1,
    packageId: null,
    customerName: "Test Klant",
    customerPhone: PHONE,
    referenceCode: "ABC123",
    status,
    startsAt: Date.now() + 2 * 24 * 3600_000,
    staffId: 1,
    staffName: "Emma",
  };
}

// --- 1. Geannuleerde boeking + allowCancelled (de fix) -------------------------
const cancelled = await findBookingForCustomer(stubDb([bookingRow("cancelled")]), {
  bookingId: 42,
  phone: PHONE,
  allowCancelled: true,
});
check("geannuleerd + allowCancelled: boeking wordt teruggegeven", cancelled.status, "cancelled");
check("geannuleerd + allowCancelled: juiste boeking", cancelled.id, 42);

const cancelledByCode = await findBookingForCustomer(stubDb([bookingRow("cancelled")]), {
  referenceCode: "abc123",
  allowCancelled: true,
});
check("geannuleerd via code + allowCancelled: boeking wordt teruggegeven", cancelledByCode.status, "cancelled");

// --- 2. Geannuleerde boeking zonder flag (verzetten/annuleren) ------------------
await checkThrows(
  "geannuleerd zonder flag: weigert met nette fout",
  () => findBookingForCustomer(stubDb([bookingRow("cancelled")]), { bookingId: 42, phone: PHONE }),
  "Deze boeking is al geannuleerd.",
);
await checkThrows(
  "geannuleerd via code zonder flag: weigert met nette fout",
  () => findBookingForCustomer(stubDb([bookingRow("cancelled")]), { referenceCode: "ABC123" }),
  "Deze boeking is al geannuleerd.",
);

// --- 3. Bevestigde boeking (ongewijzigd gedrag) ----------------------------------
const confirmed = await findBookingForCustomer(stubDb([bookingRow("confirmed")]), {
  bookingId: 42,
  phone: PHONE,
});
check("bevestigd zonder flag: boeking wordt teruggegeven", confirmed.status, "confirmed");

const confirmedWithFlag = await findBookingForCustomer(stubDb([bookingRow("confirmed")]), {
  bookingId: 42,
  phone: PHONE,
  allowCancelled: true,
});
check("bevestigd + allowCancelled: boeking wordt teruggegeven", confirmedWithFlag.status, "confirmed");

// --- 4. Overige fouten blijven hetzelfde ------------------------------------------
await checkThrows(
  "verkeerd telefoonnummer: niet gevonden",
  () => findBookingForCustomer(stubDb([bookingRow("confirmed")]), { bookingId: 42, phone: "0499999999" }),
  "Boeking niet gevonden voor dit telefoonnummer.",
);
await checkThrows(
  "onbekende referentiecode: niet gevonden",
  () => findBookingForCustomer(stubDb([]), { referenceCode: "XXXXXX" }),
  "Boeking niet gevonden met deze referentiecode.",
);
await checkThrows(
  "geen identificatie: vraagt om code of telefoon",
  () => findBookingForCustomer(stubDb([]), {}),
  "Geef je referentiecode of telefoonnummer op.",
);

// --- Uitslag ----------------------------------------------------------------------
console.log(`rebook-fix: ${passed} geslaagd, ${failed} gefaald`);
if (failures.length > 0) {
  for (const f of failures) console.log(`  FALEN: ${f}`);
  process.exit(1);
}
