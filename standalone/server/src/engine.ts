// Booking engine for the product version: categories and standard service
// templates are fixed reference data, but businesses, their services, opening
// hours, blocked periods and bookings all come from the database. Availability
// is real: opening hours minus actual bookings minus blocked periods, all in
// Europe/Brussels wall-clock time. There is no simulated occupancy.

export const TZ = "Europe/Brussels";
export const SLOT_STEP_MIN = 30;
export const LEAD_MIN = 20;
export const HORIZON_DAYS = 14;

export type CategoryId = "kapper" | "restaurant" | "schoonheid";

export interface ServiceTemplate {
  id: string;
  label: string;
  durationMin: number;
  priceCents: number | null;
}

export interface Category {
  id: CategoryId;
  label: string;
  tagline: string;
  templates: ServiceTemplate[];
}

export const CATEGORIES: Category[] = [
  {
    id: "kapper",
    label: "Kapper",
    tagline: "Klaar terwijl je wacht? Nee — gewoon meteen terecht.",
    templates: [
      { id: "knippen-heren", label: "Knippen — heren", durationMin: 30, priceCents: 2400 },
      { id: "knippen-dames", label: "Knippen — dames", durationMin: 45, priceCents: 3800 },
      { id: "kleuren-knippen", label: "Kleuren & knippen", durationMin: 105, priceCents: 6900 },
      { id: "baard", label: "Baardverzorging", durationMin: 30, priceCents: 1900 },
      { id: "kinderen", label: "Kinderknipbeurt", durationMin: 30, priceCents: 1700 },
    ],
  },
  {
    id: "restaurant",
    label: "Restaurant",
    tagline: "Een tafel vanavond, zonder vijf zaken af te bellen.",
    templates: [
      { id: "lunch", label: "Lunch", durationMin: 90, priceCents: null },
      { id: "diner", label: "Diner", durationMin: 120, priceCents: null },
      { id: "diner-groep", label: "Diner — groep (5+ personen)", durationMin: 150, priceCents: null },
    ],
  },
  {
    id: "schoonheid",
    label: "Schoonheidssalon",
    tagline: "Verzorging of ontspanning, op het eerste vrije moment.",
    templates: [
      { id: "gelaat", label: "Gelaatsverzorging", durationMin: 60, priceCents: 5500 },
      { id: "massage", label: "Ontspanningsmassage", durationMin: 60, priceCents: 5000 },
      { id: "manicure", label: "Manicure", durationMin: 45, priceCents: 3200 },
      { id: "pedicure", label: "Pedicure", durationMin: 45, priceCents: 3500 },
      { id: "wenkbrauwen", label: "Wenkbrauwen & wimpers", durationMin: 30, priceCents: 2500 },
    ],
  },
];

export function getCategory(id: string): Category | undefined {
  return CATEGORIES.find((c) => c.id === id);
}

export function getTemplate(categoryId: string, templateId: string): ServiceTemplate | undefined {
  return getCategory(categoryId)?.templates.find((t) => t.id === templateId);
}

// --- Access-code hashing (pure TS SHA-256; no host modules in actions) --------

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/** SHA-256 hex digest of a UTF-8 string. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 2 ** 32));
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < paddedLen; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (s0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0]! + a) >>> 0; H[1] = (H[1]! + b) >>> 0; H[2] = (H[2]! + c) >>> 0; H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0; H[5] = (H[5]! + f) >>> 0; H[6] = (H[6]! + g) >>> 0; H[7] = (H[7]! + h) >>> 0;
  }
  return H.map((n) => n.toString(16).padStart(8, "0")).join("");
}

// --- Europe/Brussels date helpers -------------------------------------------

const partsFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export interface BrusselsDate {
  y: number;
  mo: number;
  d: number;
}

export function brusselsDateOf(ms: number): BrusselsDate {
  const parts = partsFmt.formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { y: get("year"), mo: get("month"), d: get("day") };
}

export function dateStrOf({ y, mo, d }: BrusselsDate): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${y}-${p(mo)}-${p(d)}`;
}

export function addDays(dateStr: string, days: number): string {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + days));
  return dateStrOf({ y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() });
}

export function weekdayOf(dateStr: string): number {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

const offsetFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

function tzOffsetMs(atMs: number): number {
  const parts = offsetFmt.formatToParts(new Date(atMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(atMs / 1000) * 1000;
}

/** Epoch ms for a Brussels wall-clock date + minutes-after-midnight. */
export function brusselsToMs(dateStr: string, minutes: number): number {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  const h = Math.floor(minutes / 60);
  const mi = minutes % 60;
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let utc = guess - tzOffsetMs(guess);
  const second = guess - tzOffsetMs(utc);
  if (second !== utc) utc = second;
  return utc;
}

/** "donderdag 10 december" voor een "YYYY-MM-DD"-datum. */
export function nlDateLabel(dateStr: string): string {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  return new Intl.DateTimeFormat("nl-BE", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(Date.UTC(y, mo - 1, d, 12)));
}

const nlDateTimeFmt = new Intl.DateTimeFormat("nl-BE", {
  timeZone: TZ,
  weekday: "long",
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "donderdag 10 december om 16:00" voor een epoch-ms (Brusselse wandklok). */
export function nlDateTimeLabel(ms: number): string {
  const parts = nlDateTimeFmt.formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} om ${get("hour")}:${get("minute")}`;
}

export function parseHm(hm: string): number {
  const [h = 0, m = 0] = hm.split(":").map(Number);
  return h * 60 + m;
}

export function hmOf(minutes: number): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(minutes / 60))}:${p(minutes % 60)}`;
}

const hmOfMsFmt = new Intl.DateTimeFormat("nl-BE", {
  timeZone: TZ,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "16:00" voor een epoch-ms (Brusselse wandklok). */
export function hmOfMs(ms: number): string {
  return hmOfMsFmt.format(new Date(ms));
}

// --- Availability -------------------------------------------------------------

export interface OpeningWindow {
  openMin: number;
  closeMin: number;
  breakStartMin: number | null;
  breakEndMin: number | null;
}

/** One staff member linked to a service, with their own blocks and bookings. */
export interface StaffMember {
  id: number;
  name: string;
  blocks: BlockedSpan[];
  bookings: BookingSpan[];
}

export interface BizData {
  id: number;
  seats: number;
  /** Default buffer (minutes) after each booking when the service has none. */
  bufferMin: number;
  /** Opening windows per weekday (0 = Sunday); empty array = closed. */
  windowsByWeekday: Map<number, OpeningWindow[]>;
  /** Staff linked to the service being checked; empty = seat-based availability. */
  staff: StaffMember[];
}

export interface BookingSpan {
  /** Database-id van de boeking (om één boeking uit te sluiten bij verzetten). */
  id?: number;
  startsAtMs: number;
  durationMin: number;
  /** Staff member the booking is assigned to (null/undefined = unassigned). */
  staffId?: number | null;
  /** Effective buffer after this booking, in minutes. */
  bufferMin?: number;
}

export interface BlockedSpan {
  startsAtMs: number;
  endsAtMs: number;
}

/** Een sluitingsperiode (startDate t/m endDate, "YYYY-MM-DD") als één
 *  geblokkeerd tijdvak: van 00:00 op de startdag tot 24:00 op de einddag
 *  (Brusselse wandklok). Zo slaan slotsFor/firstFreeSlot gesloten dagen
 *  automatisch over, ook voor "Eerst vrij" en de chat. */
export function closureToBlockedSpan(startDate: string, endDate: string): BlockedSpan {
  return { startsAtMs: brusselsToMs(startDate, 0), endsAtMs: brusselsToMs(endDate, 24 * 60) };
}

// --- Belgische feestdagen --------------------------------------------------------
// Vaste feestdagen (zelfde datum elk jaar) + beweeglijke feestdagen rond
// Pasen (Paasmaandag, Hemelvaart, Pinkstermaandag). Dit is de wettelijke
// Belgische lijst; verandert België de lijst, dan moet deze functie
// aangevuld worden — de beweeglijke data worden elk jaar opnieuw
// berekend met de computus hieronder, die hoeven nooit handmatig bij.

export interface BelgianHoliday {
  /** "YYYY-MM-DD" (Brussels). */
  date: string;
  label: string;
}

/** Paaszondag (Gregoriaanse computus, anoniem algoritme). */
export function easterSundayDate(year: number): { y: number; mo: number; d: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { y: year, mo: month, d: day };
}

/** Alle Belgische feestdagen van een jaar, gesorteerd op datum. */
export function belgianHolidays(year: number): BelgianHoliday[] {
  const p = (n: number) => String(n).padStart(2, "0");
  const fixed = (mo: number, d: number, label: string): BelgianHoliday => ({
    date: `${year}-${p(mo)}-${p(d)}`,
    label,
  });
  const easter = easterSundayDate(year);
  const easterStr = `${easter.y}-${p(easter.mo)}-${p(easter.d)}`;
  const list: BelgianHoliday[] = [
    fixed(1, 1, "Nieuwjaar"),
    { date: addDays(easterStr, 1), label: "Paasmaandag" },
    fixed(5, 1, "Dag van de Arbeid"),
    { date: addDays(easterStr, 39), label: "O.L.H. Hemelvaart" },
    { date: addDays(easterStr, 50), label: "Pinkstermaandag" },
    fixed(7, 21, "Nationale feestdag"),
    fixed(8, 15, "O.L.V. Hemelvaart"),
    fixed(11, 1, "Allerheiligen"),
    fixed(11, 11, "Wapenstilstand"),
    fixed(12, 25, "Kerstmis"),
  ];
  return list.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** De eerstvolgende feestdagen vanaf een datum (inclusief die dag),
 *  maximaal `count` stuks. Kijkt in het huidige en het volgende jaar,
 *  zodat de lijst nooit leegloopt rond de jaarwisseling. */
export function upcomingBelgianHolidays(fromDateStr: string, count: number): BelgianHoliday[] {
  const out: BelgianHoliday[] = [];
  const year = Number(fromDateStr.slice(0, 4));
  for (const y of [year, year + 1]) {
    for (const h of belgianHolidays(y)) {
      if (h.date >= fromDateStr) out.push(h);
      if (out.length >= count) return out;
    }
  }
  return out;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export interface SlotInfo {
  startsAtMs: number;
  totalSeats: number;
  freeSeats: number;
  staffId: number | null;
  staffName: string | null;
}

/** Tijdvenster in minuten vanaf middernacht (Brusselse wandklok): alleen
 *  slots waarvan de starttijd in [afterMin, beforeMin) valt, tellen mee.
 *  Beide grenzen zijn optioneel; ontbreekt een grens, dan is er aan die
 *  kant geen beperking. */
export interface TimeWindow {
  afterMin?: number | null;
  beforeMin?: number | null;
}

/** Splits a window at its break (if any) into one or two sub-windows. */
function splitWindow(w: OpeningWindow): { openMin: number; closeMin: number }[] {
  if (w.breakStartMin == null || w.breakEndMin == null) {
    return [{ openMin: w.openMin, closeMin: w.closeMin }];
  }
  return [
    { openMin: w.openMin, closeMin: w.breakStartMin },
    { openMin: w.breakEndMin, closeMin: w.closeMin },
  ];
}

/** End of the span a booking blocks, including its buffer. */
function blockedEndMs(b: BookingSpan, defaultBufferMin: number): number {
  return b.startsAtMs + (b.durationMin + (b.bufferMin ?? defaultBufferMin)) * 60_000;
}

/** True when a staff member is free for [startsAtMs, endsAtMs): no overlapping
 *  own booking (with buffer), no overlapping unassigned booking and no block. */
function isStaffFree(
  m: StaffMember,
  startsAtMs: number,
  endsAtMs: number,
  unassigned: BookingSpan[],
  defaultBufferMin: number,
): boolean {
  if (m.blocks.some((b) => overlaps(startsAtMs, endsAtMs, b.startsAtMs, b.endsAtMs))) return false;
  const spans = [...m.bookings, ...unassigned];
  return !spans.some((b) => overlaps(startsAtMs, endsAtMs, b.startsAtMs, blockedEndMs(b, defaultBufferMin)));
}

/**
 * All bookable slots for one business + service duration on one Brussels date.
 * A window with a break is split in two. A slot is full when it overlaps a
 * blocked period, or — seat-based — when the number of overlapping real
 * bookings (each blocking [start, end + buffer]) reaches the business's
 * seats. When the service has linked staff, availability is per staff member
 * (capacity 1 each): a slot lists the first free staff member, with
 * freeSeats = number of free staff members. With staffId, only that member's
 * slots are returned.
 */
export function slotsFor(
  biz: BizData,
  durationMin: number,
  dateStr: string,
  bookings: BookingSpan[],
  blocked: BlockedSpan[],
  nowMs: number,
  staffId?: number,
  timeWindow?: TimeWindow,
): SlotInfo[] {
  const windows = biz.windowsByWeekday.get(weekdayOf(dateStr));
  if (!windows || windows.length === 0) return [];
  const earliest = nowMs + LEAD_MIN * 60_000;
  const staffList = staffId !== undefined ? biz.staff.filter((s) => s.id === staffId) : biz.staff;
  const useStaff = staffList.length > 0;
  // In staff mode an unassigned booking blocks every staff member.
  const unassigned = useStaff ? bookings.filter((b) => b.staffId == null) : [];
  const out: SlotInfo[] = [];
  for (const w of windows) {
    for (const part of splitWindow(w)) {
      for (let t = part.openMin; t + durationMin <= part.closeMin; t += SLOT_STEP_MIN) {
        // Tijdvenster (bv. "na 16 uur"): alleen slots die in het venster starten.
        if (timeWindow?.afterMin != null && t < timeWindow.afterMin) continue;
        if (timeWindow?.beforeMin != null && t >= timeWindow.beforeMin) continue;
        const startsAtMs = brusselsToMs(dateStr, t);
        if (startsAtMs <= earliest) continue;
        const endsAtMs = startsAtMs + durationMin * 60_000;
        if (blocked.some((b) => overlaps(startsAtMs, endsAtMs, b.startsAtMs, b.endsAtMs))) {
          out.push({
            startsAtMs,
            totalSeats: useStaff ? staffList.length : biz.seats,
            freeSeats: 0,
            staffId: null,
            staffName: null,
          });
          continue;
        }
        if (useStaff) {
          const freeStaff = staffList.filter((m) =>
            isStaffFree(m, startsAtMs, endsAtMs, unassigned, biz.bufferMin),
          );
          const first = staffId !== undefined ? staffList[0] ?? null : freeStaff[0] ?? null;
          out.push({
            startsAtMs,
            totalSeats: staffList.length,
            freeSeats: freeStaff.length,
            staffId: first ? first.id : null,
            staffName: first ? first.name : null,
          });
        } else {
          const taken = bookings.filter((b) =>
            overlaps(startsAtMs, endsAtMs, b.startsAtMs, blockedEndMs(b, biz.bufferMin)),
          ).length;
          out.push({
            startsAtMs,
            totalSeats: biz.seats,
            freeSeats: Math.max(0, biz.seats - taken),
            staffId: null,
            staffName: null,
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.startsAtMs - b.startsAtMs);
}

/** First free slot for a business + duration within the horizon, or null.
 *  Met een tijdvenster telt alleen een slot waarvan de starttijd in het
 *  venster valt. */
export function firstFreeSlot(
  biz: BizData,
  durationMin: number,
  bookings: BookingSpan[],
  blocked: BlockedSpan[],
  nowMs: number,
  onlyDateStr?: string,
  staffId?: number,
  timeWindow?: TimeWindow,
): SlotInfo | null {
  const today = dateStrOf(brusselsDateOf(nowMs));
  if (onlyDateStr) {
    return (
      slotsFor(biz, durationMin, onlyDateStr, bookings, blocked, nowMs, staffId, timeWindow).find(
        (s) => s.freeSeats > 0,
      ) ?? null
    );
  }
  for (let day = 0; day < HORIZON_DAYS; day++) {
    const first = slotsFor(
      biz,
      durationMin,
      addDays(today, day),
      bookings,
      blocked,
      nowMs,
      staffId,
      timeWindow,
    ).find((s) => s.freeSeats > 0);
    if (first) return first;
  }
  return null;
}
