ALTER TABLE `people` ADD `photo_asset_id` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `person_entity_links` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `person_entity_links_person_idx` ON `person_entity_links` (`person_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `person_entity_links_unique_idx` ON `person_entity_links` (`person_id`,`kind`,`target_id`);
