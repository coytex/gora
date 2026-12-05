CREATE TABLE IF NOT EXISTS `reminders` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`notes` text,
	`due_at` integer NOT NULL,
	`time_zone` text,
	`rrule` text,
	`status` text DEFAULT 'open' NOT NULL,
	`completed_at` integer,
	`snoozed_until` integer,
	`occurrence` integer DEFAULT 0 NOT NULL,
	`person_id` text,
	`project_id` text,
	`chat_id` text,
	`source` text DEFAULT 'user' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `reminders_due_at_idx` ON `reminders` (`due_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `reminders_status_idx` ON `reminders` (`status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `device_action_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`tool_call_id` text NOT NULL,
	`ok` integer NOT NULL,
	`detail` text,
	`device_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `device_action_reports_call_idx` ON `device_action_reports` (`run_id`,`tool_call_id`);
--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `alert_minutes` integer;
