CREATE TABLE `deploy_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`offer_id` text,
	`server_id` text,
	`domain_id` text,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error` text,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE INDEX `deploy_tasks_status_idx` ON `deploy_tasks` (`status`);--> statement-breakpoint
CREATE INDEX `deploy_tasks_offer_id_idx` ON `deploy_tasks` (`offer_id`);--> statement-breakpoint
CREATE TABLE `domains` (
	`id` text PRIMARY KEY NOT NULL,
	`domain` text NOT NULL,
	`server_id` text,
	`offer_id` text,
	`cf_zone_id` text,
	`cf_record_id` text,
	`bp_managed` integer DEFAULT 0 NOT NULL,
	`proxy_enabled` integer DEFAULT 1 NOT NULL,
	`ssl_enabled` integer DEFAULT 0 NOT NULL,
	`ssl_mode` text,
	`reg_type` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`ssl_expires_at` text,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `domains_domain_unique` ON `domains` (`domain`);--> statement-breakpoint
CREATE INDEX `domains_server_id_idx` ON `domains` (`server_id`);--> statement-breakpoint
CREATE TABLE `servers` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`host` text NOT NULL,
	`ssh_user` text DEFAULT 'root' NOT NULL,
	`ssh_port` integer DEFAULT 22 NOT NULL,
	`ssh_auth` text DEFAULT 'password' NOT NULL,
	`ssh_secret_enc` text NOT NULL,
	`public_ip` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`last_error` text,
	`last_health_at` integer,
	`created_at` integer,
	`updated_at` integer
);
