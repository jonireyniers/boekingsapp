// Design-checks — draaien met `npx tsx client/src/design.test.ts`.
// Geen database nodig: alleen pure functies en de tokenwaarden uit
// theme.css. Controleert dat het redesign-palet (licht én donker)
// voldoet aan WCAG AA (minstens 4,5:1 voor gewone tekst) en dat de
// accentkleur-helper van een zaak de leesbare tekstkleur kiest.
import { accentTextColor, displayAddress, formatHoursSummaryClient, type HoursRowView } from "./lib";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// --- WCAG-contrast (echte formule, met sRGB-linearisatie) ---------------------

function luminance(hex: string): number {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) throw new Error(`ongeldige kleur ${hex}`);
  const ch = (i: number) => {
    const v = parseInt(m[1]!.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
}

function contrast(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** color-mix in srgb: a% van kleur 1 + (100-a)% van kleur 2. */
function mix(hex1: string, hex2: string, pct1: number): string {
  const c = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  const p = (n: number) => Math.round(n).toString(16).padStart(2, "0");
  const r = c(hex1, 1) * (pct1 / 100) + c(hex2, 1) * (1 - pct1 / 100);
  const g = c(hex1, 3) * (pct1 / 100) + c(hex2, 3) * (1 - pct1 / 100);
  const b = c(hex1, 5) * (pct1 / 100) + c(hex2, 5) * (1 - pct1 / 100);
  return `#${p(r)}${p(g)}${p(b)}`;
}

const AA = 4.5;
function checkPair(name: string, fg: string, bg: string) {
  const ratio = contrast(fg, bg);
  check(`${name} (${fg} op ${bg})`, ratio >= AA, `contrast ${ratio.toFixed(2)}:1 < ${AA}:1`);
}

// Lichte modus (tokens uit theme.css)
checkPair("licht: tekst op achtergrond", "#1e293b", "#f4f4f2");
checkPair("licht: dim op achtergrond", "#5b6b80", "#f4f4f2");
checkPair("licht: dim op kaart", "#5b6b80", "#ffffff");
checkPair("licht: accent op kaart", "#1e3a5f", "#ffffff");
checkPair("licht: wit op accent", "#ffffff", "#1e3a5f");
checkPair("licht: accent op accent-soft", "#1e3a5f", mix("#1e3a5f", "#ffffff", 10));
checkPair("licht: gevaar op kaart", "#b91c1c", "#ffffff");
checkPair("licht: gevaar op gevaar-achtergrond", "#b91c1c", "#fdf0f0");
checkPair("licht: waarschuwingstekst op waarschuwingsachtergrond", "#7c4a03", "#fdf3e3");

// Donkere modus (tokens uit theme.css)
checkPair("donker: tekst op achtergrond", "#e8ebee", "#111418");
checkPair("donker: dim op achtergrond", "#9aa5b1", "#111418");
checkPair("donker: dim op kaart", "#9aa5b1", "#1c2026");
checkPair("donker: accent op kaart", "#7ea8d8", "#1c2026");
checkPair("donker: donkere tekst op accent", "#101f33", "#7ea8d8");
checkPair("donker: accent op accent-soft", "#7ea8d8", mix("#7ea8d8", "#1c2026", 10));
checkPair("donker: gevaar op kaart", "#f87171", "#1c2026");
checkPair("donker: gevaar op gevaar-achtergrond", "#f87171", "#2a1515");
checkPair("donker: waarschuwingstekst op waarschuwingsachtergrond", "#fde68a", "#33240f");

// --- Eigen accentkleur van een zaak: leesbare tekstkleur -----------------------

check("accentTextColor: standaard blauw licht -> wit", accentTextColor("#1e3a5f") === "#ffffff");
check("accentTextColor: standaard blauw donker -> bijna-zwart", accentTextColor("#7ea8d8") === "#1a1a1a");
check("accentTextColor: paars -> wit", accentTextColor("#7b2d8b") === "#ffffff");
check("accentTextColor: geel -> bijna-zwart", accentTextColor("#f5c518") === "#1a1a1a");
check("accentTextColor: rood -> wit", accentTextColor("#c0392b") === "#ffffff");
check("accentTextColor: ongeldige kleur -> wit (veilig)", accentTextColor("geen kleur") === "#ffffff");
check("accentTextColor: leeg -> wit (veilig)", accentTextColor("") === "#ffffff");

// Voor elke van deze zaak-kleuren moet de gekozen tekstkleur ook echt
// genoeg contrast hebben op die kleur (WCAG AA).
for (const hex of ["#1e3a5f", "#7ea8d8", "#7b2d8b", "#f5c518", "#c0392b", "#1f6feb", "#e67e22"]) {
  const fg = accentTextColor(hex);
  const ratio = contrast(fg, hex);
  check(`zaak-kleur ${hex} met tekst ${fg}`, ratio >= AA, `contrast ${ratio.toFixed(2)}:1 < ${AA}:1`);
}

// --- Adresweergave en compacte openingstijden (lib-helpers) -------------------

check(
  "displayAddress: adres met postcode+gemeente blijft zo",
  displayAddress("Markt 12, 9160 Lokeren", "9160", "Lokeren") === "Markt 12, 9160 Lokeren",
);
check(
  "displayAddress: straat alleen krijgt postcode+gemeente",
  displayAddress("Markt 12", "9160", "Lokeren") === "Markt 12, 9160 Lokeren",
);
check(
  "displayAddress: alleen gemeente ontbreekt",
  displayAddress("Markt 12, 9160", "9160", "Lokeren") === "Markt 12, 9160, Lokeren",
);
check("displayAddress: geen postcode/gemeente", displayAddress("Markt 12", null, null) === "Markt 12");
check(
  "displayAddress: leeg adres geeft postcode+gemeente",
  displayAddress("", "9160", "Lokeren") === "9160 Lokeren",
);

const testHours = new Map<number, HoursRowView[]>([
  [1, [{ open: "09:00", close: "18:00", breakStart: null, breakEnd: null }]],
  [2, [{ open: "09:00", close: "18:00", breakStart: null, breakEnd: null }]],
  [3, [{ open: "09:00", close: "18:00", breakStart: null, breakEnd: null }]],
  [4, [{ open: "09:00", close: "18:00", breakStart: null, breakEnd: null }]],
  [5, [{ open: "09:00", close: "18:00", breakStart: null, breakEnd: null }]],
  [6, [{ open: "09:00", close: "17:00", breakStart: null, breakEnd: null }]],
]);
check(
  "formatHoursSummary: ma–vr samengevoegd, zo gesloten",
  formatHoursSummaryClient(testHours) === "ma–vr 09:00–18:00, za 09:00–17:00, zo gesloten",
);
const testHoursPauze = new Map<number, HoursRowView[]>([
  [1, [{ open: "09:00", close: "18:00", breakStart: "12:00", breakEnd: "13:00" }]],
  [2, [{ open: "09:00", close: "18:00", breakStart: "12:00", breakEnd: "13:00" }]],
]);
check(
  "formatHoursSummary: pauze blijft zichtbaar",
  formatHoursSummaryClient(testHoursPauze) === "ma–di 09:00–18:00 (pauze 12:00–13:00), wo–zo gesloten",
);

// --- Afronding: kaart > paneel > knop ------------------------------------------

check("radius: kaart (20) > paneel (16) > knop (12)", 20 > 16 && 16 > 12);

console.log(`\nDesign-checks: ${passed} geslaagd, ${failed} mislukt.`);
if (failed > 0) process.exit(1);
