ALTER TABLE `goals` ADD `emoji` text;
--> statement-breakpoint
ALTER TABLE `goals` ADD `category` text;
--> statement-breakpoint
ALTER TABLE `goals` ADD `progress_mode` text DEFAULT 'value' NOT NULL;
--> statement-breakpoint
ALTER TABLE `goals` ADD `manual_progress` integer;
--> statement-breakpoint
ALTER TABLE `goals` ADD `sort_order` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `goals` ADD `completed_at` integer;
--> statement-breakpoint
ALTER TABLE `goals` ADD `deleted_at` integer;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `goal_milestones` (
	`id` text PRIMARY KEY NOT NULL,
	`goal_id` text NOT NULL,
	`title` text NOT NULL,
	`done` integer DEFAULT 0 NOT NULL,
	`done_at` integer,
	`due_date` integer,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `goal_milestones_goal_idx` ON `goal_milestones` (`goal_id`,`position`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `goal_links` (
	`id` text PRIMARY KEY NOT NULL,
	`goal_id` text NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `goal_links_unique_idx` ON `goal_links` (`goal_id`,`kind`,`target_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `goal_events` (
	`id` text PRIMARY KEY NOT NULL,
	`goal_id` text NOT NULL,
	`kind` text NOT NULL,
	`body` text,
	`value` integer,
	`created_at` integer,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `goal_events_goal_idx` ON `goal_events` (`goal_id`,`created_at`);
