-- 0009_batch6.sql — Postgres-dialect, idempotent waar mogelijk.
-- Uitbreiding: pakketten (diensten combineren tot één boeking),
-- boeken voor iemand anders (naam van de persoon op de boeking) en
-- meerdere vestigingen per zaak (batch 6). Geen bestaande tabellen of
-- kolommen worden verwijderd of hernoemd.

-- --- meerdere vestigingen -------------------------------------------------------
-- Een vestiging is een gewone zaak-rij met parent_business_id naar de
-- hoofdvestiging. Vestigingen delen het e-mailadres en de toegangscode
-- van de hoofdvestiging (de code-hash van een vestiging wordt berekend
-- met de slug van de hoofdvestiging, zie authBusiness); diensten,
-- openingstijden en medewerkers zijn per vestiging.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS parent_business_id BIGINT;

-- --- boeken voor iemand anders ---------------------------------------------------
-- Naam van de persoon voor wie de boeking is ("mijn moeder", "Jan").
-- De boeker (customer_name) blijft de contactpersoon; opzoeken via
-- telefoonnummer of referentiecode werkt daardoor onveranderd.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS booked_for_name TEXT NOT NULL DEFAULT '';

-- --- pakketten ---------------------------------------------------------------------
-- Een pakket boekt de klant als één boeking met één tijdslot; de boeking
-- bewaart het pakket (package_id) en de pakketnaam als serviceLabel.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS package_id BIGINT;

-- Eén pakket van een zaak: eigen naam, prijs en totale duur. De duur is
-- de som van de diensten of een eigen duur die de zaak kiest.
CREATE TABLE IF NOT EXISTS packages (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  label TEXT NOT NULL,
  price_cents INTEGER,
  duration_min INTEGER NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at BIGINT NOT NULL
);

-- Welke diensten in een pakket zitten (minstens 2, hoogstens 10).
CREATE TABLE IF NOT EXISTS package_services (
  package_id BIGINT NOT NULL,
  service_id BIGINT NOT NULL,
  PRIMARY KEY (package_id, service_id)
);
