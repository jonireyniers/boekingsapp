// Staff-hint checks — draaien met `npx tsx server/src/staffhint.test.ts`.
// Bugfix: "mijn moeder wordt 60, ik wil haar verwennen met iets
// ontspannends zaterdagmiddag" gaf live "Ik ken geen medewerker met de
// naam 'Iets'": de medewerkersherkenning las "met iets" als een
// medewerker genaamd "Iets". Een gewoon woord is nooit een naam:
// stoplijst + regel "bekende voornaam of hoofdletter in de
// oorspronkelijke tekst". Geen database nodig. Dit bestand zit NIET in
// de server-build (uitgesloten in server/tsconfig.json).
import {
  applyLlmIntent,
  freshAiState,
  keywordExtract,
  normalizeStaffHint,
  parseStaffHint,
} from "./actions";
import { buildSystemPrompt, type LlmCatalog, type LlmIntent } from "./llm";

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

function checkTrue(name: string, actual: boolean): void {
  check(name, actual, true);
}

const KNOWN = ["Emma", "Lotte", "Sophie", "Jonas"];
const PROBLEM =
  "mijn moeder wordt 60, ik wil haar verwennen met iets ontspannends zaterdagmiddag";

// --- De probleemzin: geen medewerkersfout meer -------------------------------

const problem = keywordExtract([{ role: "user", content: PROBLEM }], freshAiState, KNOWN);
check("probleemzin: geen medewerkershint", problem.staffNameHint, null);
const problemNoList = keywordExtract([{ role: "user", content: PROBLEM }], freshAiState);
check("probleemzin zonder lijst: geen medewerkershint", problemNoList.staffNameHint, null);
check("probleemzin: 'met iets' geen hint", parseStaffHint("ik wil haar verwennen met iets"), null);
check("probleemzin: 'met iets leuks' geen hint", parseStaffHint("met iets leuks"), null);
check("probleemzin: 'voor iets ontspannends' geen hint", parseStaffHint("voor iets ontspannends"), null);

// --- Gewone woorden zijn nooit een naam --------------------------------------

check("stopwoord: 'met iemand' geen hint", parseStaffHint("met iemand"), null);
check("stopwoord: 'met twee personen' geen hint", parseStaffHint("met twee personen"), null);
check("stopwoord: 'met korting' geen hint", parseStaffHint("met korting"), null);
check("stopwoord: 'met mijn moeder' geen hint", parseStaffHint("met mijn moeder"), null);
check("stopwoord: 'met iedereen' geen hint", parseStaffHint("met iedereen"), null);
check("stopwoord: hoofdletter 'Iets' toch geen hint", parseStaffHint("met Iets"), null);
check("stopwoord: 'bij dezelfde kapper' geen hint", parseStaffHint("bij dezelfde kapper"), null);

// --- Bestaande medewerker blijft werken --------------------------------------

check("medewerker: 'bij Emma' herkend", parseStaffHint("ik wil naar de kapper bij Emma"), "emma");
check(
  "medewerker: 'bij emma' (kleine letters, bekende naam) herkend",
  parseStaffHint("ik wil naar de kapper bij emma", KNOWN),
  "emma",
);
check(
  "medewerker: 'bij emma' zonder lijst geen hint (alleen hoofdletterregel)",
  parseStaffHint("ik wil naar de kapper bij emma"),
  null,
);
check("medewerker: 'liefst bij Lotte' herkend", parseStaffHint("liefst bij Lotte"), "lotte");
check("medewerker: 'met Sophie' herkend", parseStaffHint("met Sophie"), "sophie");
check("medewerker: 'door Emma' herkend", parseStaffHint("graag door Emma"), "emma");
const staffEmma = keywordExtract(
  [{ role: "user", content: "ik wil naar de kapper bij Emma" }],
  freshAiState,
  KNOWN,
);
check("chat: 'bij Emma' via keywordExtract", staffEmma.staffNameHint, "emma");
const staffEmmaLower = keywordExtract(
  [{ role: "user", content: "ik wil naar de kapper bij emma" }],
  freshAiState,
  KNOWN,
);
check("chat: 'bij emma' (kleine letters) via keywordExtract", staffEmmaLower.staffNameHint, "emma");

// --- Onbekende naam met hoofdletter vraagt nog steeds door -------------------

check("onbekend: 'bij Piet' blijft een hint", parseStaffHint("ik wil naar de kapper bij Piet"), "piet");
check(
  "onbekend: 'bij Piet' met lijst blijft een hint",
  parseStaffHint("ik wil naar de kapper bij Piet", KNOWN),
  "piet",
);
check(
  "onbekend: 'bij piet' (kleine letters, onbekend) geen hint",
  parseStaffHint("ik wil naar de kapper bij piet", KNOWN),
  null,
);

// --- Gedeelde regel (normalizeStaffHint) --------------------------------------

check("regel: bekende naam in kleine letters", normalizeStaffHint("emma", KNOWN), "emma");
check("regel: onbekende naam met hoofdletter", normalizeStaffHint("Piet", KNOWN), "piet");
check("regel: gewoon woord in kleine letters", normalizeStaffHint("iets", KNOWN), null);
check("regel: gewoon woord met hoofdletter toch geweigerd", normalizeStaffHint("Iets", KNOWN), null);
check("regel: lege invoer", normalizeStaffHint("  ", KNOWN), null);

// --- LLM-overlay: staffName uit de LLM ----------------------------------------

function bookIntent(staffName: string | null): LlmIntent {
  return {
    intent: "book",
    category: "schoonheid",
    templateId: null,
    timing: null,
    date: null,
    afterMin: null,
    beforeMin: null,
    staffName,
    refCode: null,
    phone: null,
    name: null,
    partySize: null,
    bookedFor: null,
  };
}

check(
  "llm: staffName 'iets' wordt genegeerd",
  applyLlmIntent(freshAiState, bookIntent("iets"), Date.now(), KNOWN).staffNameHint,
  null,
);
check(
  "llm: staffName 'Emma' wordt overgenomen",
  applyLlmIntent(freshAiState, bookIntent("Emma"), Date.now(), KNOWN).staffNameHint,
  "emma",
);
check(
  "llm: staffName 'emma' (kleine letters, bekende naam) wordt overgenomen",
  applyLlmIntent(freshAiState, bookIntent("emma"), Date.now(), KNOWN).staffNameHint,
  "emma",
);
check(
  "llm: staffName 'Piet' (onbekend, hoofdletter) blijft een hint",
  applyLlmIntent(freshAiState, bookIntent("Piet"), Date.now(), KNOWN).staffNameHint,
  "piet",
);
check(
  "llm: staffName 'Emma' zonder lijst blijft werken (hoofdletterregel)",
  applyLlmIntent(freshAiState, bookIntent("Emma"), Date.now()).staffNameHint,
  "emma",
);

// --- LLM-prompt: staffName mag nooit een gewoon woord zijn --------------------

const catalog: LlmCatalog = {
  categories: [
    {
      id: "kapper",
      label: "Kapper",
      templates: [{ id: "knippen-heren", label: "Knippen — heren" }],
    },
    {
      id: "restaurant",
      label: "Restaurant",
      templates: [{ id: "diner", label: "Diner" }],
    },
    {
      id: "schoonheid",
      label: "Schoonheidssalon",
      templates: [{ id: "massage", label: "Massage" }],
    },
  ],
  staffNames: { kapper: ["Emma", "Lotte"], restaurant: [], schoonheid: ["Sophie"] },
};
const prompt = buildSystemPrompt(catalog, Date.now());
checkTrue("prompt: staffName nooit een gewoon woord", prompt.includes("nooit een gewoon woord"));

// --- Uitslag -------------------------------------------------------------------

console.log(`\nStaff-hint: ${passed} geslaagd, ${failed} mislukt.`);
if (failures.length > 0) {
  console.log("Mislukt:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
