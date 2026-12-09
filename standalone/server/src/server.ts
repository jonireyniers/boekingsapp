import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { z } from "zod";
import { Actions } from "./actions.js";
import { db } from "./db.js";
import { runMigrations } from "./migrate.js";
import { seedExamples } from "./seed.js";

const app = new Hono();

// POST /api/<actienaam> voor elke actie; JSON-body = args, antwoord = response-JSON.
// Bij een fout: status 400 met { "error": "<Nederlandse melding>" }.
// Bedrijfsfouten uit de acties zijn korte Nederlandse meldingen; technische
// fouten (bv. databasefouten met SQL erin) krijgen een generieke melding,
// zodat er geen SQL of schema-details naar de client lekken.
function toClientError(err: Error): string {
  const msg = err.message;
  const looksTechnical =
    msg.startsWith("Failed query") ||
    msg.includes("ECONN") ||
    msg.includes("password authentication") ||
    msg.includes("connect ") ||
    /select\s+["\w]/i.test(msg) ||
    msg.length > 200;
  return looksTechnical ? "Er ging iets mis. Probeer het opnieuw." : msg;
}

for (const [name, handler] of Object.entries(Actions)) {
  app.post(`/api/${name}`, async (c) => {
    try {
      const args: unknown = await c.req.json().catch(() => ({}));
      const result = await handler(db, args);
      return c.json(result);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return c.json({ error: "Ongeldige invoer. Controleer de gegevens en probeer opnieuw." }, 400);
      }
      if (err instanceof Error) {
        return c.json({ error: toClientError(err) }, 400);
      }
      return c.json({ error: "Er ging iets mis. Probeer het opnieuw." }, 400);
    }
  });
}

app.all("/api/*", (c) => c.json({ error: "Onbekende actie." }, 404));

// Statische client (Vite-build in client/dist) + SPA-fallback naar index.html.
const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist");
const distExists = existsSync(distDir);

if (distExists) {
  app.use("/*", serveStatic({ root: distDir }));
  app.get("*", (c) => {
    const indexHtml = readFileSync(path.join(distDir, "index.html"), "utf8");
    return c.html(indexHtml);
  });
} else {
  app.get("*", (c) => c.text("client nog niet gebouwd", 404));
}

app.notFound((c) => c.text("Niet gevonden.", 404));

const port = Number(process.env.PORT ?? 3000);

// Bij het opstarten eerst alle openstaande migraties uitvoeren
// (idempotent via schema_migrations), zodat de databasetabellen altijd
// bestaan voordat de server luistert.
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL ontbreekt. Zet DATABASE_URL in de omgeving en start de server opnieuw.");
  process.exit(1);
}
try {
  await runMigrations();
} catch (err) {
  console.error("Server start niet: migratie mislukt:", err instanceof Error ? err.message : err);
  process.exit(1);
}

// Lege database? Vul hem met voorbeeldzaken, zodat de app niet leeg is.
// Idempotent: seedExamples doet niets als er al zaken in de database staan.
try {
  if (await seedExamples(db)) {
    console.log("Voorbeeldzaken aangemaakt.");
  }
} catch (err) {
  console.error("Server start niet: seed mislukt:", err instanceof Error ? err.message : err);
  process.exit(1);
}

serve({ fetch: app.fetch, port }, (info) => {
  console.log(
    `Boekingsapp luistert op http://localhost:${info.port} (DATABASE_URL: ${process.env.DATABASE_URL ? "aanwezig" : "ontbreekt"})`,
  );
});
