CREATE TABLE IF NOT EXISTS picklist_storage_reservations (
  group_id TEXT PRIMARY KEY,
  bytes_reserved INTEGER NOT NULL CHECK(bytes_reserved >= 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS picklist_reservation_created ON picklist_storage_reservations(created_at);
