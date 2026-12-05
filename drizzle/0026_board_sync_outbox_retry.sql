ALTER TABLE `board_sync_outbox` ADD `next_attempt_at` integer;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `board_sync_outbox_retry_idx` ON `board_sync_outbox` (`status`,`next_attempt_at`);
