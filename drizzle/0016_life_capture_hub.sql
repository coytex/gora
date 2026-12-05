CREATE TABLE `note_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE `note_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`content_html` text,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
ALTER TABLE `notes` ADD `content_html` text;--> statement-breakpoint
ALTER TABLE `notes` ADD `folder_id` text REFERENCES `note_folders`(`id`) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
ALTER TABLE `notes` ADD `deleted_at` integer;--> statement-breakpoint
CREATE INDEX `notes_folder_id_idx` ON `notes` (`folder_id`);--> statement-breakpoint
CREATE INDEX `notes_deleted_at_idx` ON `notes` (`deleted_at`);--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS `notes_fts` USING fts5(
	`note_id` UNINDEXED,
	`title`,
	`content`
);--> statement-breakpoint
ALTER TABLE `diary_folders` ADD `hidden_from_list` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `diary_entries` ADD `content_html` text;--> statement-breakpoint
ALTER TABLE `diary_entries` ADD `mood_energy` integer;--> statement-breakpoint
ALTER TABLE `diary_entries` ADD `mood_stress` integer;--> statement-breakpoint
ALTER TABLE `diary_entries` ADD `attachments` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `diary_entries` ADD `ai_can_edit` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `habits` ADD `target_per_period` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `habits` ADD `started_at` integer;--> statement-breakpoint
ALTER TABLE `habits` ADD `is_active` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `habits` ADD `schedule` text DEFAULT '[0,1,2,3,4,5,6]' NOT NULL;--> statement-breakpoint
ALTER TABLE `habits` ADD `reminder_time` text;--> statement-breakpoint
ALTER TABLE `habit_logs` ADD `value` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `habit_relapses` ADD `trigger` text;--> statement-breakpoint
CREATE TABLE `habit_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`habit_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`habit_id`) REFERENCES `habits`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `habit_comments_habit_id_idx` ON `habit_comments` (`habit_id`);--> statement-breakpoint
UPDATE `habits` SET `started_at` = `created_at` WHERE `started_at` IS NULL;
