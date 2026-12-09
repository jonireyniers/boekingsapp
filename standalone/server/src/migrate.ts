/**
 * Idempotente migratie-runner: voert de SQL-bestanden in
 * standalone/drizzle/ in volgorde (lexicografisch: 0001, 0002, …) uit
 * tegen DATABASE_URL, en legt elke toegepaste migratie vast in de
 * tracking-tabel `schema_migrations` (filename TEXT PRIMARY KEY,
 * applied_at BIGINT). Een bestand dat al in de tracking-tabel staat,
 * wordt overgeslagen, zodat de runner veilig bij elke serverstart kan
 * draaien.
 *
 * Baseline-gedrag: als de tabel `businesses` al bestaat maar de
 * tracking-tabel leeg is, is de database al gemigreerd met het oude
 * (niet-tracking) script. Alle huidige bestanden worden dan als
 * toegepast gemarkeerd ZONDER ze uit te voeren.
 *
 * Elke migratie draait binnen één transactie (BEGIN/COMMIT, ROLLBACK
 * bij een fout) en wordt pas daarna in de tracking-tabel vastgelegd.
 *
 * Draaibaar met: npm run migrate  (tsx server/src/migrate.ts)
 * of:            node server/dist/migrate.js
 * Importeren vanuit server.ts triggert geen migratie: main() draait
 * alleen als dit bestand direct wordt gestart.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const drizzleDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../drizzle");

/**
 * Voert alle nog niet toegepaste migraties uit tegen DATABASE_URL.
 * Gooit een Error als DATABASE_URL ontbreekt of een migratie faalt.
 * Maakt zelf een `pg` Pool aan (importeert db.ts bewust niet, om
 * importcycli te voorkomen) en sluit die weer af.
 */
export async function runMigrations(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL ontbreekt. Zet DATABASE_URL in de omgeving en probeer opnieuw.");
  }
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const files = (await readdir(drizzleDir))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    if (files.length === 0) {
      throw new Error(`Geen .sql-bestanden gevonden in ${drizzleDir}.`);
    }

    await pool.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at BIGINT NOT NULL
      )`,
    );

    const appliedResult = await pool.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations",
    );
    const applied = new Set(appliedResult.rows.map((r) => r.filename));

    if (applied.size === 0) {
      const businessesResult = await pool.query<{ exists: boolean }>(
        `SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'businesses'
        ) AS exists`,
      );
      if (businessesResult.rows[0]?.exists) {
        // Baseline: database is al gemigreerd met het oude script zonder
        // tracking. Markeer alles als toegepast zonder uit te voeren.
        console.log(
          "Tabel 'businesses' bestaat al maar schema_migrations is leeg: bestaande database als baseline gemarkeerd, migraties worden niet opnieuw uitgevoerd.",
        );
        for (const file of files) {
          await pool.query(
            "INSERT INTO schema_migrations (filename, applied_at) VALUES ($1, $2) ON CONFLICT (filename) DO NOTHING",
            [file, Date.now()],
          );
        }
        console.log("Migraties voltooid (baseline).");
        return;
      }
    }

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`Migratie overgeslagen (al toegepast): ${file}`);
        continue;
      }
      const sql = await readFile(path.join(drizzleDir, file), "utf8");
      console.log(`Migratie uitvoeren: ${file}`);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (filename, applied_at) VALUES ($1, $2)",
          [file, Date.now()],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }
    console.log("Migraties voltooid.");
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  try {
    await runMigrations();
  } catch (err) {
    console.error("Migratie mislukt:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

// Alleen uitvoeren als dit bestand direct wordt gestart
// (npm run migrate / node server/dist/migrate.js), niet bij import
// vanuit server.ts.
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  void main();
}
