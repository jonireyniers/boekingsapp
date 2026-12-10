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

/** Compacte openingsuren, bv. "ma–vr 09:00–18:00, za 09:00–17:00,
 *  zo gesloten". Dagen met dezelfde uren worden samengevoegd —
 *  dezelfde regels als de server (formatHoursSummary in actions.ts),
 *  maar dan voor de uren zoals de client ze kent. */
export interface HoursRowView {
  open: string;
  close: string;
  breakStart: string | null;
  breakEnd: string | null;
}

export function formatHoursSummaryClient(hoursByDay: Map<number, HoursRowView[]>): string {
  const dayAbbr = ["zo", "ma", "di", "wo", "do", "vr", "za"];
  const byDay = new Map<number, string>();
  for (const wd of DAY_ORDER) {
    const rows = hoursByDay.get(wd) ?? [];
    byDay.set(
      wd,
      rows.length === 0
        ? "gesloten"
        : rows
            .map(
              (h) =>
                `${h.open}–${h.close}${h.breakStart && h.breakEnd ? ` (pauze ${h.breakStart}–${h.breakEnd})` : ""}`,
            )
            .join(", "),
    );
  }
  const groups: { idxs: number[]; text: string }[] = [];
  DAY_ORDER.forEach((wd, i) => {
    const text = byDay.get(wd)!;
    const last = groups[groups.length - 1];
    if (last && last.text === text && last.idxs[last.idxs.length - 1] === i - 1) last.idxs.push(i);
    else groups.push({ idxs: [i], text });
  });
  return groups
    .map((g) => {
      const days = g.idxs.map((i) => dayAbbr[DAY_ORDER[i]!]!);
      const dayText = days.length === 1 ? days[0]! : `${days[0]}–${days[days.length - 1]}`;
      return `${dayText} ${g.text}`;
    })
    .join(", ");
}

export const inputCls =
  "w-full rounded-control border border-border bg-surface px-3 py-2.5 text-base text-text outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20";
export const labelCls = "mb-1 block text-sm font-semibold text-text";
export const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-control bg-accent px-4 py-3 font-semibold text-on-accent shadow-sm transition hover:bg-accent-hover active:scale-[0.98] disabled:opacity-50 min-h-11";
export const ghostBtn =
  "inline-flex items-center justify-center gap-2 rounded-control border border-border bg-surface px-4 py-2.5 font-semibold text-text shadow-sm transition hover:bg-accent-soft active:scale-[0.98] disabled:opacity-50 min-h-11";

// --- Gedeelde kaart- en titelstijlen (redesign) ---------------------------------
// Eén plek voor de terugkerende patronen, zodat finder, bedrijfspagina,
// dashboard, chat en bevestigingsscherm er hetzelfde uitzien.

/** Hoofdkaart: afgerond, dunne rand, zachte schaduw, ruime padding. */
export const cardCls = "rounded-card border border-border bg-surface p-5 shadow-card sm:p-6";
/** Binnenpaneel: kleiner dan een kaart, zonder schaduw. */
export const panelCls = "rounded-panel border border-border bg-surface p-4";
/** Titel van een klantsectie (finder, “Vandaag nog vrij”, “Mijn boekingen”). */
export const sectionTitleCls = "text-xl font-extrabold tracking-tight text-text";
/** Ondertitel onder een sectietitel. */
export const sectionSubCls = "text-sm text-dim";
/** Titel van een dashboardsectie, met icoon ervoor. */
export const dashTitleCls = "flex items-center gap-2 text-lg font-extrabold text-text";
/** Klein label boven een titel of kaart (“Eerst vrij”, “Vandaag”). */
export const eyebrowCls = "text-xs font-bold uppercase tracking-wide text-accent";
/** Gevaar-knop (annuleren, verwijderen, stoppen): omlijnd rood, nooit
 *  gevuld — zo blijft de tekst leesbaar in lichte én donkere modus. */
export const dangerBtnCls =
  "inline-flex items-center justify-center gap-2 rounded-control border border-danger-border bg-danger-bg px-3 py-2 text-sm font-semibold text-danger disabled:opacity-50 min-h-9";
/** Kleine tekstknop in gevaar-kleur (bijv. “Logo verwijderen”). */
export const dangerTextCls = "text-sm font-semibold text-danger";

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

// --- Eigen boekingslink per zaak ------------------------------------------------

/** Deelbare boekingslink van een zaak: opent haar bedrijfspagina
 *  rechtstreeks (`/?zaak=<slug>`). De slug is stabiel en leesbaar, de
 *  app leest de parameter bij het opstarten en opent de zaak. */
export function bookingLinkFor(origin: string, slug: string): string {
  return `${origin.replace(/\/$/, "")}/?zaak=${encodeURIComponent(slug)}`;
}

/** Leest de `zaak`-parameter uit de URL (eigen boekingslink), of null. */
export function bookingSlugFromUrl(): string | null {
  try {
    const slug = new URLSearchParams(window.location.search).get("zaak");
    return slug && slug.trim().length > 0 ? slug.trim() : null;
  } catch {
    return null;
  }
}

/** Routebeschrijving naar een zaak (Google Maps, rijden). Null als er
 *  geen bruikbaar adres is: liever geen link dan een kapotte link. */
export function routeUrlFor(address: string, postcode?: string | null, city?: string | null): string | null {
  const addr = address.trim();
  if (!addr) return null;
  const parts = [addr, postcode?.trim(), city?.trim()].filter((p) => p);
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(parts.join(", "))}`;
}

/** Adres zoals het getoond wordt: het adresveld bevat vaak postcode
 *  en gemeente al ("Markt 12, 9160 Lokeren"), dus die worden alleen
 *  toegevoegd als ze er nog niet in staan — anders staat de gemeente
 *  er dubbel. */
export function displayAddress(address: string, postcode?: string | null, city?: string | null): string {
  const addr = address.trim();
  if (!addr) return [postcode?.trim(), city?.trim()].filter((p) => p).join(" ");
  const missing: string[] = [];
  const pc = postcode?.trim() ?? "";
  const ct = city?.trim() ?? "";
  if (pc && !addr.includes(pc)) missing.push(pc);
  if (ct && !addr.toLowerCase().includes(ct.toLowerCase())) missing.push(ct);
  return missing.length > 0 ? `${addr}, ${missing.join(" ")}` : addr;
}

// --- Vaste voorkeuren van de klant (batch 7, localStorage) --------------------

/** Vaste voorkeuren van de klant: opgeslagen in de browser, zonder
 *  account. Bij een nieuwe boeking worden ze automatisch als
 *  standaardkeuze ingevuld, op de bedrijfspagina en in de chat. De
 *  klant kan ze wijzigen of wissen. */
export interface CustomerPreferences {
  businessId: number | null;
  staffId: number | null;
  /** Voornaam van de voorkeursmedewerker (zoals de chat die gebruikt). */
  staffName: string | null;
  category: "kapper" | "restaurant" | "schoonheid" | null;
  templateId: string | null;
  templateLabel: string | null;
}

const PREFERENCES_KEY = "boekingsapp-voorkeuren";

export function loadCustomerPreferences(): CustomerPreferences | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(PREFERENCES_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const p = parsed as Record<string, unknown>;
    const category = p.category;
    const validCategory =
      category === "kapper" || category === "restaurant" || category === "schoonheid" ? category : null;
    return {
      businessId: typeof p.businessId === "number" ? p.businessId : null,
      staffId: typeof p.staffId === "number" ? p.staffId : null,
      staffName: typeof p.staffName === "string" ? p.staffName : null,
      category: validCategory,
      templateId: typeof p.templateId === "string" ? p.templateId : null,
      templateLabel: typeof p.templateLabel === "string" ? p.templateLabel : null,
    };
  } catch {
    return null;
  }
}

export function saveCustomerPreferences(prefs: CustomerPreferences): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(prefs));
  } catch {
    // Opslag niet beschikbaar (bv. privemodus): voorkeuren werken dan niet.
  }
}

export function clearCustomerPreferences(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(PREFERENCES_KEY);
  } catch {
    // Opslag niet beschikbaar.
  }
}

/** Voorkeuren in de vorm die de chat meeneemt (alleen behandeling en
 *  medewerker; de categorie kiest de klant zelf in het gesprek). */
export function toChatPreferences(prefs: CustomerPreferences | null): {
  staffNameHint: string | null;
  templateId: string | null;
  category: "kapper" | "restaurant" | "schoonheid" | null;
} {
  if (!prefs) return { staffNameHint: null, templateId: null, category: null };
  return { staffNameHint: prefs.staffName, templateId: prefs.templateId, category: prefs.category };
}

// --- Favoriete zaken (localStorage, geen account nodig) -------------------------

const FAVORITES_KEY = "boekingsapp-favorieten";

export function loadFavoriteIds(): number[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  } catch {
    return [];
  }
}

/** Schakelt een favoriet aan/uit en geeft de nieuwe lijst terug. */
export function toggleFavoriteId(id: number): number[] {
  const current = loadFavoriteIds();
  const next = current.includes(id) ? current.filter((v) => v !== id) : [...current, id];
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
  } catch {
    /* opslag niet beschikbaar */
  }
  return next;
}

/** Favorieten eerst, binnen elke groep de bestaande volgorde behouden. */
export function sortFavoritesFirst<T extends { id: number }>(list: T[], favoriteIds: number[]): T[] {
  const fav = new Set(favoriteIds);
  return [...list].sort((a, b) => Number(fav.has(b.id)) - Number(fav.has(a.id)));
}

// --- CSV download ---------------------------------------------------------------

export function downloadCsv(filename: string, csv: string): void {
  // BOM vooraan, zodat Excel de Nederlandse tekens goed toont.
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Kortingsacties (zelfde regels als de server) --------------------------------

export interface PromotionView {
  serviceId: number | null;
  weekday: number | null;
  startDate: string;
  endDate: string;
  percent: number;
}

export function weekdayOfDateStr(dateStr: string): number {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/** Zelfde regels als de server: binnen de periode, juiste dienst (of alle
 *  diensten) en juiste weekdag (of elke dag). */
export function promoAppliesTo(promo: PromotionView, serviceId: number, dateStr: string): boolean {
  if (dateStr < promo.startDate || dateStr > promo.endDate) return false;
  if (promo.serviceId !== null && promo.serviceId !== serviceId) return false;
  if (promo.weekday !== null && weekdayOfDateStr(dateStr) !== promo.weekday) return false;
  return true;
}

/** Prijs na korting op een datum; hoogste percentage wint, kortingen
 *  stapelen niet. */
export function discountedPriceCentsClient(
  priceCents: number | null,
  promos: PromotionView[],
  serviceId: number,
  dateStr: string,
): number | null {
  if (priceCents === null) return null;
  let best = 0;
  for (const p of promos) {
    if (promoAppliesTo(p, serviceId, dateStr) && p.percent > best) best = p.percent;
  }
  if (best <= 0) return priceCents;
  return Math.max(0, Math.round((priceCents * (100 - best)) / 100));
}

/** Geeft de leesbare tekstkleur op een accentkleur terug: wit op een
 *  donkere kleur, bijna-zwart op een lichte kleur. Zo blijft de pagina
 *  leesbaar wat de zaak ook kiest (de kleur zelf wordt op de server
 *  gevalideerd als #RRGGBB). */
export function accentTextColor(hex: string): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return "#ffffff";
  const r = parseInt(m[1]!.slice(0, 2), 16);
  const g = parseInt(m[1]!.slice(2, 4), 16);
  const b = parseInt(m[1]!.slice(4, 6), 16);
  // Relatieve luminantie (WCAG): onder 0,45 is de kleur donker genoeg
  // voor witte tekst.
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.45 ? "#ffffff" : "#1a1a1a";
}

/** Leest een bestand (logo of foto) als data-URI in, zodat het als
 *  tekst in de database bewaard kan worden (geen binaire bestanden). */
export function readFileAsDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Bestand kon niet gelezen worden."));
    reader.readAsDataURL(file);
  });
}
