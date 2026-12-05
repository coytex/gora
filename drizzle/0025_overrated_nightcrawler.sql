ALTER TABLE `boards` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `boards` ADD `remote_updated_at` integer;--> statement-breakpoint
ALTER TABLE `boards` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `boards` ADD `dirty` integer DEFAULT 0 NOT NULL;