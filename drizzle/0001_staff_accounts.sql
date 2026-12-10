CREATE TABLE staff_accounts (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('importer','picker','packer')),
  status TEXT NOT NULL CHECK (status IN ('pending','active','disabled')),
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE staff_sessions (
  token_hash TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES staff_accounts(id),
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX staff_sessions_expires ON staff_sessions(expires);
--> statement-breakpoint
CREATE TABLE staff_rates (
  key TEXT PRIMARY KEY,
  window INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
