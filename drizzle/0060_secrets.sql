CREATE TABLE `secret_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`ciphertext` blob NOT NULL,
	`backend` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `secret_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`secret_id` text NOT NULL,
	`at` integer NOT NULL,
	`action` text NOT NULL,
	`chat_id` text,
	`tool` text,
	FOREIGN KEY (`secret_id`) REFERENCES `secrets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `secret_usage_secret_at_idx` ON `secret_usage` (`secret_id`,`at`);--> statement-breakpoint
CREATE TABLE `secrets` (
	`id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`project_id` text,
	`name` text NOT NULL,
	`ciphertext` blob NOT NULL,
	`backend` text NOT NULL,
	`fingerprint` text NOT NULL,
	`last4` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_used_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "secrets_scope_check" CHECK(("secrets"."scope" = 'global' AND "secrets"."project_id" IS NULL) OR ("secrets"."scope" = 'project' AND "secrets"."project_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `secrets_global_name_idx` ON `secrets` (`name`) WHERE "secrets"."scope" = 'global';--> statement-breakpoint
CREATE UNIQUE INDEX `secrets_project_name_idx` ON `secrets` (`project_id`,`name`) WHERE "secrets"."scope" = 'project';--> statement-breakpoint
CREATE INDEX `secrets_fingerprint_idx` ON `secrets` (`fingerprint`);