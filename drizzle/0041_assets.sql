CREATE TABLE IF NOT EXISTS `assets` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`owner_type` text,
	`owner_id` text,
	`name` text NOT NULL,
	`mime` text DEFAULT 'application/octet-stream' NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`sha256` text,
	`relative_path` text,
	`external_path` text,
	`created_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `assets_owner_idx` ON `assets` (`owner_type`,`owner_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `asset_backfill_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`asset_id` text,
	`source_table` text NOT NULL,
	`source_id` text NOT NULL,
	`source_field` text NOT NULL,
	`original_value` text NOT NULL,
	`outcome` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `space_sources` ADD COLUMN `asset_id` text;
--> statement-breakpoint
ALTER TABLE `projects` ADD COLUMN `icon_asset_id` text;
