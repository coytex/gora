CREATE TABLE IF NOT EXISTS `chat_modes` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`system_prompt` text DEFAULT '' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `memory_nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`mode_id` text,
	`kind` text DEFAULT 'fact' NOT NULL,
	`title` text NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`summary` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`meta` text DEFAULT '{}' NOT NULL,
	`importance` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`mode_id`) REFERENCES `chat_modes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `memory_nodes_mode_id_idx` ON `memory_nodes` (`mode_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `memory_nodes_kind_idx` ON `memory_nodes` (`kind`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `memory_edges` (
	`id` text PRIMARY KEY NOT NULL,
	`from_node_id` text NOT NULL,
	`to_node_id` text NOT NULL,
	`relation` text DEFAULT 'related' NOT NULL,
	`weight` integer,
	`note` text,
	`created_at` integer,
	FOREIGN KEY (`from_node_id`) REFERENCES `memory_nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_node_id`) REFERENCES `memory_nodes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `memory_edges_from_node_id_idx` ON `memory_edges` (`from_node_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `memory_edges_to_node_id_idx` ON `memory_edges` (`to_node_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `agent_experiences` (
	`id` text PRIMARY KEY NOT NULL,
	`task` text NOT NULL,
	`context_summary` text DEFAULT '' NOT NULL,
	`strategy` text DEFAULT '' NOT NULL,
	`outcome` text DEFAULT 'partial' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`mode_id` text,
	`source_chat_id` text,
	`created_at` integer,
	FOREIGN KEY (`mode_id`) REFERENCES `chat_modes`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `agent_experiences_mode_id_idx` ON `agent_experiences` (`mode_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `agent_experiences_outcome_idx` ON `agent_experiences` (`outcome`);--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS `agent_experiences_fts` USING fts5(
	`experience_id` UNINDEXED,
	`task`,
	`context_summary`,
	`strategy`,
	`tags`
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `people_memory_node_id_idx` ON `people` (`memory_node_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `person_board_items` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`type` text DEFAULT 'note' NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`memory_node_id` text,
	`pos_x` integer DEFAULT 0 NOT NULL,
	`pos_y` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`color` text,
	`pinned` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`memory_node_id`) REFERENCES `memory_nodes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `person_board_items_person_id_idx` ON `person_board_items` (`person_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `person_board_items_memory_node_id_idx` ON `person_board_items` (`memory_node_id`);
