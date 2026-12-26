-- ScopeLock D1 Schema (0001_init.sql)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  pi_uid TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'free', -- 'free' | 'project_shield' | 'pro_contractor'
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  domain TEXT NOT NULL, -- 'home' | 'auto'
  category TEXT NOT NULL, -- e.g. 'plumbing', 'roofing', 'electrical', 'hvac', 'remodel', 'brakes', 'transmission', 'bodywork', 'diagnostics'
  property_or_vehicle TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'quoting', -- 'quoting' | 'locked' | 'in_progress' | 'completed'
  winning_quote_id TEXT,
  scope_json TEXT NOT NULL DEFAULT '{}',
  scope_version INTEGER NOT NULL DEFAULT 1,
  scope_hash TEXT NOT NULL DEFAULT '',
  owner_signed_name TEXT,
  owner_signed_at TEXT,
  contractor_signed_name TEXT,
  contractor_signed_at TEXT,
  shield_unlocked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS scope_versions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  scope_json TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  owner_signed_name TEXT,
  owner_signed_at TEXT,
  contractor_signed_name TEXT,
  contractor_signed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  contractor_name TEXT NOT NULL,
  contractor_phone TEXT NOT NULL DEFAULT '',
  contractor_pi_username TEXT NOT NULL DEFAULT '',
  raw_text TEXT NOT NULL DEFAULT '',
  photo_data_url TEXT,
  parts_total REAL NOT NULL DEFAULT 0,
  labor_total REAL NOT NULL DEFAULT 0,
  other_total REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  warranty_text TEXT NOT NULL DEFAULT '',
  timeline_text TEXT NOT NULL DEFAULT '',
  line_items_json TEXT NOT NULL DEFAULT '[]',
  flags_json TEXT NOT NULL DEFAULT '[]',
  license_number TEXT NOT NULL DEFAULT '',
  license_photo_url TEXT,
  insurance_expiry TEXT NOT NULL DEFAULT '',
  insurance_photo_url TEXT,
  verified_pro INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS contractor_links (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_preview TEXT NOT NULL,
  contractor_label TEXT NOT NULL DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS change_orders (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  co_number TEXT NOT NULL, -- 'CO-01', 'CO-02'
  proposed_by TEXT NOT NULL, -- 'contractor' | 'owner'
  proposer_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  price_delta REAL NOT NULL,
  timeline_delta TEXT NOT NULL DEFAULT '',
  photo_data_url TEXT,
  photo_hash TEXT NOT NULL DEFAULT '',
  scope_hash_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'declined'
  decision_note TEXT NOT NULL DEFAULT '',
  decided_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS progress_photos (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  stage TEXT NOT NULL, -- 'before' | 'during' | 'after'
  caption TEXT NOT NULL,
  photo_data_url TEXT NOT NULL,
  sha256_hash TEXT NOT NULL,
  taken_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS punch_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'signed_off'
  signoff_photo_url TEXT,
  signoff_photo_hash TEXT NOT NULL DEFAULT '',
  signed_off_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  amount_usd REAL NOT NULL,
  contractor_pi_username TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'requested' | 'confirmed_paid'
  receipt_txid TEXT NOT NULL DEFAULT '',
  confirmed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS pegpay_unlocks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT,
  offer_id TEXT NOT NULL, -- 'project_shield' | 'pro_contractor'
  usd_amount REAL NOT NULL,
  pi_amount REAL NOT NULL,
  pi_usd_rate REAL NOT NULL,
  pegpay_payment_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_jobs_owner ON jobs(owner_id);
CREATE INDEX IF NOT EXISTS idx_quotes_job ON quotes(job_id);
CREATE INDEX IF NOT EXISTS idx_co_job ON change_orders(job_id);
CREATE INDEX IF NOT EXISTS idx_links_hash ON contractor_links(token_hash);
