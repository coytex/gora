CREATE TABLE `gora_agents` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`icon` text,
	`color` text,
	`system_prompt` text DEFAULT '' NOT NULL,
	`skills` text DEFAULT '[]' NOT NULL,
	`specialization` text,
	`engine` text,
	`model` text,
	`effort` text,
	`tools` text DEFAULT '{}' NOT NULL,
	`kind` text DEFAULT 'user' NOT NULL,
	`builtin_key` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`archived_at` integer,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gora_agents_slug_idx` ON `gora_agents` (`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `gora_agents_builtin_key_idx` ON `gora_agents` (`builtin_key`);--> statement-breakpoint
CREATE INDEX `gora_agents_sort_idx` ON `gora_agents` (`sort_order`);--> statement-breakpoint
ALTER TABLE `chats` ADD `agent_id` text;--> statement-breakpoint
ALTER TABLE `project_tasks` ADD `agent_id` text;