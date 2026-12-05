-- The file manager's starred and recently opened items (src/server/file-manager/marks.ts).
-- Paths are drive paths `<rootId>/<relative>`; timestamps are Unix milliseconds.
CREATE TABLE `file_stars` (
	`path` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `file_recents` (
	`path` text PRIMARY KEY NOT NULL,
	`opened_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `file_recents_opened_at_idx` ON `file_recents` (`opened_at`);
