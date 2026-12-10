-- 0005_terugkerende_afspraken.sql — Postgres-dialect, idempotent waar mogelijk.
-- Uitbreiding: terugkerende afspraken (batch 2).
-- Geen bestaande tabellen of kolommen worden gewijzigd, behalve de nieuwe
-- optionele kolom recurring_id op bookings.

-- --- recurring_bookings -------------------------------------------------------
-- Eén reeks: dezelfde dienst (en medewerker als gekozen) om de zoveel weken,
-- tot de klant stopt. first_starts_at_ms is de eerste (anker)boeking;
-- next_starts_at_ms is de volgende herhaling die nog gemaakt moet worden.
-- Concrete boekingen ontstaan pas als ze binnen de 14-daagse horizon van
-- de engine vallen (zie materializeRecurring in actions.ts); verder weg
-- liggende herhalingen bestaan nog niet als boeking.
CREATE TABLE IF NOT EXISTS recurring_bookings (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  service_id BIGINT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  staff_id BIGINT,
  staff_name TEXT NOT NULL DEFAULT '',
  interval_weeks INTEGER NOT NULL,
  first_starts_at_ms BIGINT NOT NULL,
  next_starts_at_ms BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'actief',
  created_at BIGINT NOT NULL
);

-- --- bookings.recurring_id -----------------------------------------------------
-- Koppeling van een concrete boeking aan de reeks waaruit ze voortkomt
-- (null = losse boeking, geen reeks).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS recurring_id BIGINT;
