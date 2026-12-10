-- 0008_batch5.sql — Postgres-dialect, idempotent waar mogelijk.
-- Uitbreiding: wensen bij de boeking, eigen kleur en logo per zaak,
-- feestdagen automatisch dicht, en no-show-markering per klant
-- (batch 5). Geen bestaande tabellen of kolommen worden verwijderd
-- of hernoemd.

-- --- wensen bij de boeking ------------------------------------------------------
-- Vrije tekst van de klant bij de boeking ("graag geen föhn",
-- "allergie voor amandelolie", …). Leeg = geen wens.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS wish TEXT NOT NULL DEFAULT '';

-- --- eigen kleur en logo per zaak ------------------------------------------------
-- Accentkleur (#RRGGBB, null = de standaardkleur van de app) en logo
-- als data-URI in de database (net als de foto's uit batch 3: geen
-- binaire bestanden in de repo, de GitHub-snapshot-push kan die niet
-- meenemen).
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS accent_color TEXT;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS logo_data_uri TEXT;
-- Belgische feestdagen automatisch gesloten (standaard aan; de zaak kan
-- het uitzetten als ze op een feestdag toch open is).
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS holidays_closed BOOLEAN NOT NULL DEFAULT TRUE;

-- --- no-show-markering per klant --------------------------------------------------
-- Bewuste markering door de zaak (geen automatische blokkade): de
-- klant kwam minstens twee keer niet opdagen. De klantgegevens leven
-- in `customers`, keyed by (business_id, phone).
ALTER TABLE customers ADD COLUMN IF NOT EXISTS flagged_no_show BOOLEAN NOT NULL DEFAULT FALSE;
