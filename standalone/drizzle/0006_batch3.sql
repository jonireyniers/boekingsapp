-- 0006_batch3.sql — Postgres-dialect, idempotent waar mogelijk.
-- Uitbreiding: kortingsacties, bedrijfsfoto's en reacties op reviews (batch 3).
-- Geen bestaande tabellen of kolommen worden gewijzigd.

-- --- promotions ---------------------------------------------------------------
-- Eén kortingsactie: percentage korting op één dienst (service_id null = alle
-- diensten), op één weekdag (weekday null = elke dag), binnen een
-- geldigheidsperiode (start_date t/m end_date, "YYYY-MM-DD", Brusselse datum).
-- Een verlopen actie (end_date < vandaag) doet niets meer.
CREATE TABLE IF NOT EXISTS promotions (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  service_id BIGINT,
  title TEXT NOT NULL DEFAULT '',
  percent INTEGER NOT NULL,
  weekday INTEGER,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

-- --- business_photos ----------------------------------------------------------
-- Eigen foto's van een zaak, opgeslagen als data-URI in de database
-- (tekst, geen binaire bestanden: de GitHub-snapshot-push kan geen
-- binaire bestanden pushen, en foto's horen bij de database, niet bij
-- de code). Maximaal 6 foto's per zaak, elk maximaal ±1 MB aan binaire
-- data (±1,4 MB als data-URI).
CREATE TABLE IF NOT EXISTS business_photos (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  data_uri TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

-- --- review_replies -----------------------------------------------------------
-- Eén publieke reactie van de zaak per review (review_id uniek).
CREATE TABLE IF NOT EXISTS review_replies (
  id BIGSERIAL PRIMARY KEY,
  review_id BIGINT NOT NULL UNIQUE,
  business_id BIGINT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
