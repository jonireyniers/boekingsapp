/**
 * Migratie-script: voert de SQL-bestanden in standalone/drizzle/ in
 * volgorde (lexicografisch: 0001, 0002, …) uit tegen DATABASE_URL.
 *
 * Aanpak: 0001_initial.sql is een no-op met alleen een comment. In de
 * Spaces-versie maakte 0001 de demo-tabel `entries` aan, maar die tabel
 * werd in 0002 alweer gedropt — de standalone-versie start daarom direct
 * met de producttabellen in 0002. 0001 blijft bestaan als placeholder zodat
 * de nummering gelijk loopt met de bron; het script voert elk bestand
 * (ook een bestand met alleen comments) gewoon uit.
 *
 * Draaibaar met: npm run migrate  (tsx server/src/migrate.ts)
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const drizzleDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../drizzle");

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL ontbreekt. Zet DATABASE_URL in de omgeving en probeer opnieuw.");
    process.exitCode = 1;
    return;
  }
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const files = (await readdir(drizzleDir))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    if (files.length === 0) {
      console.error(`Geen .sql-bestanden gevonden in ${drizzleDir}.`);
      process.exitCode = 1;
      return;
    }
    for (const file of files) {
      const sql = await readFile(path.join(drizzleDir, file), "utf8");
      console.log(`Migratie uitvoeren: ${file}`);
      await pool.query(sql);
    }
    console.log("Migraties voltooid.");
  } catch (err) {
    console.error("Migratie mislukt:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void main();
