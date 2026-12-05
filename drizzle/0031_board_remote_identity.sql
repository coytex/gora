ALTER TABLE `board_columns` ADD `remote_id` text;--> statement-breakpoint
ALTER TABLE `board_tasks` ADD `remote_id` text;--> statement-breakpoint
ALTER TABLE `board_sync_outbox` ADD `enqueue_order` integer;--> statement-breakpoint
UPDATE `board_columns`
SET `remote_id` = `id`
WHERE `board_id` IN (SELECT `id` FROM `boards` WHERE `kind` = 'remote');--> statement-breakpoint
UPDATE `board_tasks`
SET `remote_id` = `id`
WHERE `board_id` IN (SELECT `id` FROM `boards` WHERE `kind` = 'remote');--> statement-breakpoint
UPDATE `board_sync_outbox`
SET `enqueue_order` = `rowid`
WHERE `enqueue_order` IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `board_columns_board_remote_id_idx`
ON `board_columns` (`board_id`, `remote_id`)
WHERE `remote_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `board_tasks_board_remote_id_idx`
ON `board_tasks` (`board_id`, `remote_id`)
WHERE `remote_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `board_sync_outbox_board_enqueue_order_idx`
ON `board_sync_outbox` (`board_id`, `enqueue_order`)
WHERE `enqueue_order` IS NOT NULL;--> statement-breakpoint
CREATE TRIGGER `board_sync_outbox_assign_enqueue_order`
AFTER INSERT ON `board_sync_outbox`
WHEN NEW.`enqueue_order` IS NULL
BEGIN
  UPDATE `board_sync_outbox`
  SET `enqueue_order` = NEW.`rowid`
  WHERE `rowid` = NEW.`rowid`;
END;
