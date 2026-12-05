CREATE TABLE `telegram_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` integer NOT NULL,
	`user_id` text,
	`chat_key` text,
	`action` text NOT NULL,
	`target` text,
	`ok` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `telegram_audit_ts_idx` ON `telegram_audit` (`ts`);--> statement-breakpoint
CREATE TABLE `telegram_bindings` (
	`chat_key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`sub_chat_id` text,
	`project_id` text,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_chats` (
	`chat_key` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`topic_id` text,
	`title` text DEFAULT '' NOT NULL,
	`kind` text NOT NULL,
	`allowed` integer DEFAULT 0 NOT NULL,
	`mode` text DEFAULT 'mention' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `telegram_users` (
	`user_id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`username` text,
	`role` text NOT NULL,
	`paired_at` integer NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer
);
