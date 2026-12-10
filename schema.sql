CREATE TABLE IF NOT EXISTS staff_accounts (
 id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('importer','picker','packer','admin')),
 status TEXT NOT NULL CHECK(status IN ('pending','active','disabled')),
 salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at BIGINT NOT NULL,
 trial INTEGER NOT NULL DEFAULT 0 CHECK(trial IN (0,1))
);
CREATE TABLE IF NOT EXISTS staff_sessions (token_hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL REFERENCES staff_accounts(id), expires BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS staff_sessions_expires ON staff_sessions(expires);
CREATE TABLE IF NOT EXISTS staff_rates (key TEXT PRIMARY KEY, "window" BIGINT NOT NULL, attempts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rounds (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('picking','packing','done')), revision INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL, products INTEGER NOT NULL, orders INTEGER NOT NULL, pieces INTEGER NOT NULL,
 created_by TEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
 files_expired_at BIGINT,
 files_purged_at BIGINT,
 trial INTEGER NOT NULL DEFAULT 0 CHECK(trial IN (0,1))
);
CREATE INDEX IF NOT EXISTS rounds_updated ON rounds(updated_at DESC);
CREATE TABLE IF NOT EXISTS round_events (id TEXT PRIMARY KEY, round_id TEXT NOT NULL REFERENCES rounds(id), phase TEXT NOT NULL, actor TEXT NOT NULL, happened_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS picklist_files (key TEXT PRIMARY KEY, data BYTEA NOT NULL);
