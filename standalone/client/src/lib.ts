// Gedeelde pure helpers voor de client: datums (Europe/Brussels), prijzen,
// ICS-agendabestanden en stijlconstanten. Geen React, geen API-aanroepen.

export const TZ = "Europe/Brussels";

const ymdFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const timeFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const chipDayFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
export const fullDateFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" });
const priceFmt = new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" });

export function brusselsYmd(ms: number): { y: number; mo: number; d: number } {
  const parts = ymdFmt.formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return { y: get("year"), mo: get("month"), d: get("day") };
}

export function ymdStr(y: number, mo: number, d: number): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${y}-${p(mo)}-${p(d)}`;
}

export function todayStr(): string {
  const { y, mo, d } = brusselsYmd(Date.now());
  return ymdStr(y, mo, d);
}

export function addDaysStr(dateStr: string, n: number): string {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + n));
  return ymdStr(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function dateStrOfMs(ms: number): string {
  const { y, mo, d } = brusselsYmd(ms);
  return ymdStr(y, mo, d);
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function whenLabel(ms: number): string {
  const ds = dateStrOfMs(ms);
  const today = todayStr();
  const dayPart =
    ds === today ? "Vandaag" : ds === addDaysStr(today, 1) ? "Morgen" : capitalize(dayFmt.format(new Date(ms)));
  return `${dayPart} · ${timeFmt.format(new Date(ms))}`;
}

export function dayChipLabel(dateStr: string, offset: number): string {
  if (offset === 0) return "Vandaag";
  if (offset === 1) return "Morgen";
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  return capitalize(chipDayFmt.format(new Date(Date.UTC(y, mo - 1, d, 12))));
}

export function priceLabel(cents: number | null | undefined): string | null {
  if (cents === null || cents === undefined) return null;
  return priceFmt.format(cents / 100);
}

export function centsToEuroInput(cents: number | null): string {
  return cents === null ? "" : (cents / 100).toFixed(2).replace(".", ",");
}

export function euroInputToCents(value: string): number | null {
  const v = value.trim().replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export const WEEKDAYS = ["Zondag", "Maandag", "Dinsdag", "Woensdag", "Donderdag", "Vrijdag", "Zaterdag"];
export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

export const inputCls =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
export const labelCls = "block text-sm font-semibold text-[var(--text)] mb-1";
export const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50 min-h-11";
export const ghostBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-semibold text-[var(--text)] disabled:opacity-50 min-h-11";

// --- Omzetten van een Brusselse datum + tijd naar epoch-ms -----------------------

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
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(atMs / 1000) * 1000;
}

export function brusselsToMs(dateStr: string, minutes: number): number {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, Math.floor(minutes / 60), minutes % 60);
  let utc = guess - tzOffsetMs(guess);
  const second = guess - tzOffsetMs(utc);
  if (second !== utc) utc = second;
  return utc;
}

export function parseHmClient(hm: string): number {
  const [h = 0, m = 0] = hm.split(":").map(Number);
  return h * 60 + m;
}

// --- ICS-agendabestand (client-side gegenereerd) --------------------------------

export interface IcsBooking {
  businessName: string;
  businessAddress: string;
  serviceLabel: string;
  startsAtMs: number;
  durationMin: number;
  referenceCode: string | null;
  staffName?: string | null;
  customerName?: string;
}

function icsDate(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function icsEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

export function buildIcsText(b: IcsBooking): string {
  const uid = `${b.referenceCode ?? `boeking-${b.startsAtMs}`}@boekingsapp`;
  const descLines = [`Referentiecode: ${b.referenceCode ?? "—"}`];
  if (b.staffName) descLines.push(`Medewerker: ${b.staffName}`);
  if (b.customerName) descLines.push(`Klant: ${b.customerName}`);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Boekingsapp//Boeking//NL",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${icsDate(Date.now())}`,
    `DTSTART:${icsDate(b.startsAtMs)}`,
    `DTEND:${icsDate(b.startsAtMs + b.durationMin * 60_000)}`,
    `SUMMARY:${icsEscape(`${b.serviceLabel} bij ${b.businessName}`)}`,
    `LOCATION:${icsEscape(b.businessAddress)}`,
    `DESCRIPTION:${icsEscape(descLines.join("\n"))}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.join("\r\n")}\r\n`;
}

export function downloadIcs(b: IcsBooking): void {
  const blob = new Blob([buildIcsText(b)], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `boeking-${b.referenceCode ?? b.startsAtMs}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
