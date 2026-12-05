CREATE TABLE IF NOT EXISTS `person_links` (
	`id` text PRIMARY KEY NOT NULL,
	`from_person_id` text NOT NULL,
	`to_person_id` text NOT NULL,
	`relation` text DEFAULT 'other' NOT NULL,
	`note` text,
	`memory_edge_id` text,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`from_person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`memory_edge_id`) REFERENCES `memory_edges`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `person_links_from_person_id_idx` ON `person_links` (`from_person_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `person_links_to_person_id_idx` ON `person_links` (`to_person_id`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `person_links_unique_edge_idx` ON `person_links` (`from_person_id`,`to_person_id`,`relation`);
