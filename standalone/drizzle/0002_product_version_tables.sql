-- 0002_product_version_tables.sql — Postgres-dialect.
-- Vertaling van de SQLite-migratie uit de Spaces-versie:
-- INTEGER PRIMARY KEY AUTOINCREMENT -> BIGSERIAL PRIMARY KEY,
-- tijdstempels in milliseconden (INTEGER) -> BIGINT,
-- active (INTEGER 0/1) -> BOOLEAN DEFAULT true.
-- Tabellen en kolomnamen zijn exact gelijk aan de bron.

CREATE TABLE businesses (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  address TEXT NOT NULL,
  blurb TEXT NOT NULL DEFAULT '',
  contact_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  seats INTEGER NOT NULL DEFAULT 1,
  access_code_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'actief',
  trial_ends_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE services (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  template_id TEXT,
  label TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  price_cents INTEGER,
  active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE opening_hours (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  weekday INTEGER NOT NULL,
  open_min INTEGER NOT NULL,
  close_min INTEGER NOT NULL
);

CREATE TABLE blocked_periods (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  starts_at BIGINT NOT NULL,
  ends_at BIGINT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);

CREATE TABLE bookings (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  business_name TEXT NOT NULL,
  business_address TEXT NOT NULL,
  category TEXT NOT NULL,
  service_id BIGINT,
  service_label TEXT NOT NULL,
  starts_at BIGINT NOT NULL,
  duration_min INTEGER NOT NULL,
  price_cents INTEGER,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  cancelled_by TEXT,
  created_at BIGINT NOT NULL
);
