// LLM-laag voor de AI-assistent (Groq, gratis model).
// De assistent probeert eerst de LLM; lukt dat niet (geen sleutel,
// timeout, ongeldige JSON, rate limit), dan valt aiChat stil terug op de
// regelgebaseerde keywordExtract. Zonder GROQ_API_KEY gedraagt de chat
// zich exact zoals voorheen.
//
// De LLM geeft ALLEEN een JSON-object met de geëxtraheerde intentie
// terug. De server voert die intentie daarna uit met de bestaande
// engine- en beheerlogica en stelt het antwoord samen met de bestaande
// Nederlandse berichttemplates, zodat de antwoorden consistent blijven.
//
// Valstrikken (geverifieerd op 9 december 2026):
// - Gebruik GEEN llama-modellen: llama-3.3-70b-versatile en
//   llama-3.1-8b-instant bestaan niet meer op Groq (404). Het werkende
//   gratis model is openai/gpt-oss-120b.
// - Groq zit achter Cloudflare: de standaard Node/Python-User-Agent
//   wordt geblokkeerd met error 1010. Stuur dus een browser-User-Agent.
// - gpt-oss-120b is een reasoning-model: het besteedt een deel van het
//   tokenbudget aan redeneren. Een budget van 60 tokens gaf een leeg
//   antwoord; gebruik minstens 1000.
// - De gratis limiet is per model (voor gpt-oss-120b gerapporteerd als
//   1.000 aanvragen en 200.000 tokens per dag). Bij 429: niet opnieuw
//   proberen, maar terugvallen op de regels.
import { z } from "zod";
import { eq } from "drizzle-orm";
import * as schema from "./schema.js";
import {
  CATEGORIES,
  brusselsDateOf,
  dateStrOf,
  weekdayOf,
  type CategoryId,
} from "./engine.js";
import type { Db } from "./db.js";

export const LLM_MODEL = "openai/gpt-oss-120b";
export const LLM_TIMEOUT_MS = 20_000;
export const LLM_MAX_TOKENS = 1200;
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/** De intentie die de LLM uit het gesprek haalt. Elk veld is null als de
 *  klant het niet noemde; de server vult ontbrekende velden aan met de
 *  regels of vraagt ernaar met de bestaande vervolgvragen. */
export const llmIntentSchema = z.object({
  intent: z.enum(["book", "cancel", "reschedule", "lookup", "info_price", "info_hours", "other"]),
  category: z.enum(["kapper", "restaurant", "schoonheid"]).nullable(),
  templateId: z.string().max(40).nullable(),
  timing: z
    .enum(["asap", "today", "tomorrow", "day_after_tomorrow", "next_week", "weekend", "this_week"])
    .nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  afterMin: z.number().int().min(0).max(1439).nullable(),
  beforeMin: z.number().int().min(0).max(1439).nullable(),
  staffName: z.string().max(40).nullable(),
  refCode: z.string().max(20).nullable(),
  phone: z.string().max(24).nullable(),
  name: z.string().max(80).nullable(),
  /** Aantal personen ("tafel voor 4 personen", restaurants). */
  partySize: z.number().int().min(1).max(50).nullable(),
  /** Naam van de persoon voor wie de boeking is ("boek een knipbeurt
   *  voor mijn moeder" -> "moeder"). De boeker blijft de contactpersoon.
   *  Optioneel: een LLM-antwoord zonder dit veld blijft geldig (dan
   *  geldt er geen "voor iemand anders"). */
  bookedFor: z.string().max(80).nullable().optional(),
});
export type LlmIntent = z.infer<typeof llmIntentSchema>;

export interface LlmCatalog {
  categories: { id: CategoryId; label: string; templates: { id: string; label: string }[] }[];
  /** Voornamen van actieve medewerkers per categorie. */
  staffNames: Record<CategoryId, string[]>;
}

/** Compacte catalogus voor in de systeemprompt: alleen wat de LLM nodig
 *  heeft om een behandeling en een medewerker te herkennen. Geen prijzen,
 *  adressen of persoonsgegevens. */
export async function buildLlmCatalog(db: Db): Promise<LlmCatalog> {
  const categories: LlmCatalog["categories"] = CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    templates: c.templates.map((t) => ({ id: t.id, label: t.label })),
  }));
  const staffNames: Record<CategoryId, string[]> = { kapper: [], restaurant: [], schoonheid: [] };
  const bizRows = await db
    .select({ id: schema.businesses.id, category: schema.businesses.category })
    .from(schema.businesses)
    .where(eq(schema.businesses.status, "actief"));
  if (bizRows.length > 0) {
    const byId = new Map(bizRows.map((b) => [b.id, b.category as CategoryId]));
    const staffRows = await db
      .select({ name: schema.staff.name, businessId: schema.staff.businessId })
      .from(schema.staff)
      .where(eq(schema.staff.active, true));
    for (const s of staffRows) {
      const cat = byId.get(s.businessId);
      if (!cat) continue;
      const first = s.name.split(" ")[0];
      if (first && !staffNames[cat]!.includes(first)) staffNames[cat]!.push(first);
    }
  }
  return { categories, staffNames };
}

const WEEKDAYS_NL = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
const MONTHS_NL = [
  "januari",
  "februari",
  "maart",
  "april",
  "mei",
  "juni",
  "juli",
  "augustus",
  "september",
  "oktober",
  "november",
  "december",
];

/** Systeemprompt voor de intentie-extractie. Bewust compact gehouden:
 *  elke aanvraag telt mee voor de gratis tokenlimiet per minuut. */
export function buildSystemPrompt(catalog: LlmCatalog, nowMs: number): string {
  const today = dateStrOf(brusselsDateOf(nowMs));
  const { y, mo, d } = brusselsDateOf(nowMs);
  const todayLabel = `${WEEKDAYS_NL[weekdayOf(today)]!} ${d} ${MONTHS_NL[mo - 1]!} ${y}`;
  const treatments = catalog.categories
    .map((c) => `- ${c.id}: ${c.templates.map((t) => `${t.id} (${t.label})`).join(", ")}`)
    .join("\n");
  const staff = (["kapper", "restaurant", "schoonheid"] as CategoryId[])
    .map((c) => `${c}: ${catalog.staffNames[c]!.length > 0 ? catalog.staffNames[c]!.join(", ") : "geen"}`)
    .join(". ");
  return [
    "Je bent de boekingsassistent van Boekingsapp (kapper, restaurant of schoonheidssalon boeken in België). Antwoord ALLEEN met een JSON-object, geen andere tekst, geen markdown.",
    "",
    `Vandaag is ${todayLabel} (Europa/Brussel).`,
    "",
    "Behandelingen (gebruik exact deze ids):",
    treatments,
    "",
    `Medewerkers (voornamen): ${staff}.`,
    "",
    "JSON (alles verplicht, null als het niet genoemd wordt):",
    '{"intent": "book"|"cancel"|"reschedule"|"lookup"|"info_price"|"info_hours"|"other", "category": "kapper"|"restaurant"|"schoonheid"|null, "templateId": "<id uit de lijst>"|null, "timing": "asap"|"today"|"tomorrow"|"day_after_tomorrow"|"next_week"|"weekend"|"this_week"|null, "date": "YYYY-MM-DD"|null, "afterMin": <minuten vanaf middernacht>|null, "beforeMin": <minuten vanaf middernacht>|null, "staffName": "<voornaam>"|null, "refCode": "<6 tekens>"|null, "phone": "<nummer zoals getypt>"|null, "name": "<naam>"|null, "partySize": <aantal personen>|null, "bookedFor": "<naam van de persoon voor wie geboekt wordt>"|null}',
    "",
    "Regels:",
    "- Let vooral op het LAATSTE bericht van de klant. Eerdere berichten zijn alleen context (categorie, behandeling, medewerker).",
    '- intent: "cancel"/"reschedule" alleen voor een bestaande afspraak annuleren/verzetten. "lookup" voor "wat heb ik geboekt?"/"mijn boekingen" (bestaande afspraken opzoeken). "info_price" voor "hoeveel kost ...?". "info_hours" voor "wanneer open?". "other" voor "ja", "nee", begroetingen en bedankjes. Anders "book".',
    '- timing: "zo snel mogelijk"=asap, "vandaag"=today, "morgen"=tomorrow, "overmorgen"=day_after_tomorrow, "volgende week"=next_week, "dit weekend"=weekend, "deze week"=this_week.',
    "- date: alleen voor één concrete dag als YYYY-MM-DD. Een weekdag vul je ALTIJD in als date, nooit als timing. Een weekdag is de eerstvolgende keer, vandaag niet meegerekend. \"morgen\" is timing, geen date.",
    "- Minuten vanaf middernacht: 16:00=960, 10:30=630. \"om 16 u\"=afterMin 960. \"na/vanaf 16 u\"=afterMin 960. \"voor/vóór 12 u\"=beforeMin 720. \"tussen 10 en 12 uur\"=afterMin 600, beforeMin 720. \"'s avonds\"=afterMin 1080. \"'s ochtends\"=beforeMin 720. \"'s middags\"=afterMin 720, beforeMin 1080.",
    "- staffName: alleen een voornaam uit de lijst hierboven, nooit een gewoon woord (zoals \"iets\", \"iemand\" of \"leuks\"). Staat er geen medewerker in het gesprek, vul dan null in. refCode: 6 tekens letters/cijfers (\"morgen\" is geen code). name: alleen als de klant zijn naam zegt.",
    "- partySize: aantal personen bij een restaurant (\"tafel voor 4 personen\"=4, \"met 2 personen\"=2). Anders null.",
    "- bookedFor: naam van de persoon voor wie de klant boekt (\"boek een knipbeurt voor mijn moeder\"=moeder, \"voor Jan\"=Jan). \"Voor mij\"/\"voor mezelf\" is geen bookedFor (null). Anders null.",
    "- Verzin nooit een datum, uur, zaak of medewerker. Staat er iets niet in het gesprek, vul dan null in.",
  ].join("\n");
}

/** Haalt JSON uit een modelantwoord (ook als het in ```json-hekjes staat).
 *  Geeft null bij ongeldige JSON of velden die het schema schenden: de
 *  beller valt dan terug op de regels, in plaats van te crashen of een
 *  boeking uit te voeren op een half begrepen intentie. */
export function parseLlmIntentJson(text: string): LlmIntent | null {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    const parsed: unknown = JSON.parse(stripped);
    const checked = llmIntentSchema.safeParse(parsed);
    return checked.success ? checked.data : null;
  } catch {
    return null;
  }
}

interface GroqCallOptions {
  /** Milliseconden tot de aanvraag afgebroken wordt (test-only override). */
  timeoutMs?: number;
  /** Basis-URL (test-only override; productie gebruikt api.groq.com). */
  baseUrl?: string;
}

/** Eén chat-aanroep naar Groq. Geeft de antwoordtekst terug, of null bij
 *  elke fout (timeout, 429, 401, ongeldig antwoord). Nooit een throw:
 *  de beller valt dan terug op de regels. */
export async function callGroqChat(
  apiKey: string,
  systemPrompt: string,
  transcript: string,
  opts: GroqCallOptions = {},
): Promise<string | null> {
  const baseUrl = opts.baseUrl ?? "https://api.groq.com/openai/v1";
  const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": BROWSER_USER_AGENT,
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: transcript },
        ],
        temperature: 0.2,
        max_tokens: LLM_MAX_TOKENS,
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? LLM_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    const content = (data as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message
      ?.content;
    return typeof content === "string" && content.trim().length > 0 ? content : null;
  } catch {
    return null;
  }
}

/** Haalt de intentie van het laatste gebruikersbericht uit het gesprek
 *  via Groq. Geeft null als er geen sleutel is of als er iets misgaat:
 *  de beller gebruikt dan de regelgebaseerde extractie. Stuurt alleen
 *  het gesprek en de catalogus mee; geen opgeslagen persoonsgegevens.
 *  Een referentiecode of telefoonnummer gaat alleen mee als de gebruiker
 *  die net zelf typte om een boeking te beheren. */
export async function extractIntentWithLlm(
  db: Db,
  messages: { role: "user" | "assistant"; content: string }[],
  opts: GroqCallOptions = {},
): Promise<LlmIntent | null> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return null;
  try {
    const catalog = await buildLlmCatalog(db);
    const system = buildSystemPrompt(catalog, Date.now());
    const transcript = messages
      .slice(-10)
      .map((m) => `${m.role === "user" ? "klant" : "assistent"}: ${m.content}`)
      .join("\n");
    const content = await callGroqChat(apiKey, system, transcript, opts);
    if (!content) return null;
    return parseLlmIntentJson(content);
  } catch {
    return null;
  }
}
