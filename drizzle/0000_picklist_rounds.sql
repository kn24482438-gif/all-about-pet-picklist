CREATE TABLE rounds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('picking', 'packing', 'done')),
  revision INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,
  products INTEGER NOT NULL,
  orders INTEGER NOT NULL,
  pieces INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX rounds_updated ON rounds(updated_at DESC);
--> statement-breakpoint
CREATE TABLE round_events (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES rounds(id),
  phase TEXT NOT NULL,
  actor TEXT NOT NULL,
  happened_at INTEGER NOT NULL
);
