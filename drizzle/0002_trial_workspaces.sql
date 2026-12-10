ALTER TABLE staff_accounts ADD COLUMN trial INTEGER NOT NULL DEFAULT 0 CHECK (trial IN (0,1));
--> statement-breakpoint
ALTER TABLE rounds ADD COLUMN trial INTEGER NOT NULL DEFAULT 0 CHECK (trial IN (0,1));
--> statement-breakpoint
UPDATE staff_accounts SET trial=1 WHERE status='pending';
