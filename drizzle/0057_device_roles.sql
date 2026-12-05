CREATE TABLE `device_audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`actor_device_id` text,
	`action` text NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`detail` text
);
--> statement-breakpoint
CREATE INDEX `device_audit_log_at_idx` ON `device_audit_log` (`at`);--> statement-breakpoint
ALTER TABLE `api_devices` ADD `role` text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE `api_devices` ADD `permissions` text;