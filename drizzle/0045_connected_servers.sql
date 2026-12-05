CREATE TABLE IF NOT EXISTS `servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`host` text,
	`ssh_port` integer DEFAULT 22 NOT NULL,
	`username` text NOT NULL,
	`auth_kind` text DEFAULT 'key' NOT NULL,
	`public_key` text,
	`key_fingerprint` text,
	`host_keys` text,
	`host_key_fingerprints` text,
	`via_server_id` text,
	`has_desktop` integer DEFAULT false NOT NULL,
	`desktop_kind` text,
	`desktop_port` integer,
	`desktop_host` text,
	`origin` text DEFAULT 'manual' NOT NULL,
	`vm_name` text,
	`status` text DEFAULT 'unknown' NOT NULL,
	`status_detail` text,
	`last_checked_at` integer,
	`created_by` text DEFAULT 'owner' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`via_server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `servers_name_idx` ON `servers` (`name`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `server_secrets` (
	`server_id` text NOT NULL,
	`kind` text NOT NULL,
	`ciphertext` blob NOT NULL,
	`backend` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`server_id`, `kind`),
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `project_servers` (
	`project_id` text NOT NULL,
	`server_id` text NOT NULL,
	`attached_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `server_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_servers_server_idx` ON `project_servers` (`server_id`);
