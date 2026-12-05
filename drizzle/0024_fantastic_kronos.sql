CREATE TABLE `board_members` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`member_key` text NOT NULL,
	`display_name` text NOT NULL,
	`is_me` integer DEFAULT 0 NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`archived` integer DEFAULT 0 NOT NULL,
	`remote_updated_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `board_members_board_identity_idx` ON `board_members` (`board_id`,`member_key`);--> statement-breakpoint
CREATE INDEX `board_members_board_archived_idx` ON `board_members` (`board_id`,`archived`);--> statement-breakpoint
CREATE TABLE `board_sync_conflicts` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`task_id` text,
	`column_id` text,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`local_version` text NOT NULL,
	`server_version` text NOT NULL,
	`detected_at` integer,
	`resolved_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `board_tasks`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`column_id`) REFERENCES `board_columns`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `board_sync_conflicts_board_resolved_idx` ON `board_sync_conflicts` (`board_id`,`resolved_at`);--> statement-breakpoint
CREATE INDEX `board_sync_conflicts_task_id_idx` ON `board_sync_conflicts` (`task_id`);--> statement-breakpoint
CREATE INDEX `board_sync_conflicts_column_id_idx` ON `board_sync_conflicts` (`column_id`);--> statement-breakpoint
CREATE TABLE `board_sync_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`task_id` text,
	`column_id` text,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`operation` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`base_revision` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `board_tasks`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`column_id`) REFERENCES `board_columns`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `board_sync_outbox_board_status_idx` ON `board_sync_outbox` (`board_id`,`status`);--> statement-breakpoint
CREATE INDEX `board_sync_outbox_task_id_idx` ON `board_sync_outbox` (`task_id`);--> statement-breakpoint
CREATE INDEX `board_sync_outbox_column_id_idx` ON `board_sync_outbox` (`column_id`);--> statement-breakpoint
ALTER TABLE `board_columns` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `board_columns` ADD `remote_updated_at` integer;--> statement-breakpoint
ALTER TABLE `board_columns` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `board_columns` ADD `dirty` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `board_columns_board_position_idx` ON `board_columns` (`board_id`,`position`);--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `remote_updated_at` integer;--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `dirty` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `assignee_id` text REFERENCES board_members(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `participant_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `conflict` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `board_tasks_assignee_id_idx` ON `board_tasks` (`assignee_id`);--> statement-breakpoint
CREATE INDEX `board_tasks_board_deleted_idx` ON `board_tasks` (`board_id`,`deleted_at`);--> statement-breakpoint
ALTER TABLE `boards` ADD `kind` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `boards` ADD `remote_origin` text;--> statement-breakpoint
ALTER TABLE `boards` ADD `remote_board_id` text;--> statement-breakpoint
ALTER TABLE `boards` ADD `sync_status` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `boards` ADD `last_synced_at` integer;--> statement-breakpoint
INSERT OR IGNORE INTO `board_members` (
  `id`, `board_id`, `member_key`, `display_name`, `is_me`, `role`, `archived`
)
SELECT `id` || ':me', `id`, 'me', 'Я', 1, 'owner', 0
FROM `boards`
WHERE `kind` = 'local';--> statement-breakpoint
CREATE TRIGGER `board_members_seed_local_owner`
AFTER INSERT ON `boards`
WHEN NEW.`kind` = 'local'
BEGIN
  INSERT OR IGNORE INTO `board_members` (
    `id`, `board_id`, `member_key`, `display_name`, `is_me`, `role`, `archived`
  ) VALUES (
    NEW.`id` || ':me', NEW.`id`, 'me', 'Я', 1, 'owner', 0
  );
END;