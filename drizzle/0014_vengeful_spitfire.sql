CREATE TABLE IF NOT EXISTS `people` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`relationship` text DEFAULT 'other' NOT NULL,
	`email` text,
	`phone` text,
	`notes` text DEFAULT '' NOT NULL,
	`profile` text DEFAULT '{}' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`importance` integer DEFAULT 1 NOT NULL,
	`memory_node_id` text,
	`last_contact_at` integer,
	`next_follow_up_at` integer,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`memory_node_id`) REFERENCES `memory_nodes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `people_next_follow_up_at_idx` ON `people` (`next_follow_up_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `people_memory_node_id_idx` ON `people` (`memory_node_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `person_interactions` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`type` text DEFAULT 'note' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`happened_at` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `person_interactions_person_id_idx` ON `person_interactions` (`person_id`);