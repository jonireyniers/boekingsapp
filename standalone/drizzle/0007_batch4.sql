-- 0007_batch4.sql — Postgres-dialect, idempotent waar mogelijk.
-- Uitbreiding: tafelgrootte (max_party_size per zaak, party_size per
-- boeking) en vakantie per medewerker (batch 4). Geen bestaande
-- tabellen of kolommen worden verwijderd of hernoemd.

-- --- tafelgrootte ---------------------------------------------------------------
-- Maximum aantal personen per online boeking (alleen restaurants tonen
-- de keuze in de app); meer personen moeten bellen. Standaard 8.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS max_party_size INTEGER NOT NULL DEFAULT 8;
-- Aantal personen bij een boeking (null = niet opgegeven / geen restaurant).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS party_size INTEGER;

-- --- vakantie per medewerker ------------------------------------------------------
-- Eén vakantie/afwezigheid van één medewerker: startDate t/m endDate
-- ("YYYY-MM-DD", Brussels). Werkt zoals business_closures, maar dan per
-- medewerker.
CREATE TABLE IF NOT EXISTS staff_vacations (
  id BIGSERIAL PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
