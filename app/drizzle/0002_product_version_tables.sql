DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE businesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  trial_ends_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL,
  template_id TEXT,
  label TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  price_cents INTEGER,
  active INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE opening_hours (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL,
  weekday INTEGER NOT NULL,
  open_min INTEGER NOT NULL,
  close_min INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE blocked_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL,
  business_name TEXT NOT NULL,
  business_address TEXT NOT NULL,
  category TEXT NOT NULL,
  service_id INTEGER,
  service_label TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  duration_min INTEGER NOT NULL,
  price_cents INTEGER,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  cancelled_by TEXT,
  created_at INTEGER NOT NULL
);
