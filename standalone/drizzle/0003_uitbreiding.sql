-- 0003_uitbreiding.sql — Postgres-dialect, idempotent waar mogelijk.
-- Uitbreiding: gemeente + annuleringsbeleid + buffer op zaken, buffer op
-- diensten, pauzes in openingstijden, medewerkers (+ koppelingen en
-- blokkades), referentiecodes + medewerker + no-show op boekingen,
-- klanten en reviews.

-- --- businesses ---------------------------------------------------------------
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS city TEXT NOT NULL DEFAULT '';
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS postcode TEXT;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS cancel_hours INTEGER NOT NULL DEFAULT 24;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS buffer_min INTEGER NOT NULL DEFAULT 0;

-- --- services -----------------------------------------------------------------
ALTER TABLE services ADD COLUMN IF NOT EXISTS buffer_min INTEGER;

-- --- opening_hours ------------------------------------------------------------
ALTER TABLE opening_hours ADD COLUMN IF NOT EXISTS break_start_min INTEGER;
ALTER TABLE opening_hours ADD COLUMN IF NOT EXISTS break_end_min INTEGER;

-- --- staff --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_staff (
  service_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  PRIMARY KEY (service_id, staff_id)
);

CREATE TABLE IF NOT EXISTS staff_blocks (
  id BIGSERIAL PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  starts_at BIGINT NOT NULL,
  ends_at BIGINT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);

-- --- bookings -----------------------------------------------------------------
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reference_code TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS staff_id BIGINT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS staff_name TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS no_show BOOLEAN NOT NULL DEFAULT false;

-- Bestaande boekingen krijgen een unieke code op basis van hun id.
UPDATE bookings
SET reference_code = 'BK' || LPAD(id::text, 6, '0')
WHERE reference_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS bookings_reference_code_key
  ON bookings (reference_code);

-- --- customers ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customers (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  phone TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  UNIQUE (business_id, phone)
);

-- --- reviews ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reviews (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL,
  booking_id BIGINT NOT NULL UNIQUE,
  rating INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
