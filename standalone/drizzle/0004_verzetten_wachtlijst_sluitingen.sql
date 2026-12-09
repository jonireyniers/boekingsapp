-- 0004_verzetten_wachtlijst_sluitingen.sql — Postgres-dialect, idempotent waar mogelijk.
-- Uitbreiding: wachtlijst per zaak/dienst en sluitingsdagen (vakantie).
-- Geen bestaande tabellen of kolommen worden gewijzigd.

-- --- waitlist -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS waitlist (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  service_id BIGINT NOT NULL,
  date TEXT,
  after_min INTEGER,
  before_min INTEGER,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

-- --- business_closures --------------------------------------------------------
CREATE TABLE IF NOT EXISTS business_closures (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
