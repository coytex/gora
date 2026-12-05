CREATE TABLE api_devices (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`platform` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX api_devices_token_hash_idx ON api_devices (`token_hash`);
