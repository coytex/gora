ALTER TABLE `sub_chats` ADD `message_revision` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `workspace_suggestions` ADD `idempotency_key` text;
--> statement-breakpoint
UPDATE `workspace_suggestions`
SET `idempotency_key` = 'legacy-suggestion-v1:' || `id`
WHERE `idempotency_key` IS NULL OR length(trim(`idempotency_key`)) = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_suggestions_idempotency_idx`
ON `workspace_suggestions` (`workspace_id`, `idempotency_key`);
--> statement-breakpoint
CREATE TRIGGER `workspace_suggestions_idempotency_required_insert`
BEFORE INSERT ON `workspace_suggestions`
WHEN NEW.`idempotency_key` IS NULL
  OR length(trim(NEW.`idempotency_key`)) = 0
BEGIN
  SELECT RAISE(ABORT, 'workspace suggestion idempotency key is required');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_suggestions_idempotency_required_update`
BEFORE UPDATE OF `idempotency_key` ON `workspace_suggestions`
WHEN NEW.`idempotency_key` IS NULL
  OR length(trim(NEW.`idempotency_key`)) = 0
BEGIN
  SELECT RAISE(ABORT, 'workspace suggestion idempotency key is required');
END;
--> statement-breakpoint
ALTER TABLE `workspace_boards` ADD `is_default` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `workspace_boards`
SET `is_default` = 1
WHERE `id` = (
  SELECT candidate.`id`
  FROM `workspace_boards` AS candidate
  WHERE candidate.`workspace_id` = `workspace_boards`.`workspace_id`
  ORDER BY candidate.`position`, candidate.`created_at`, candidate.`id`
  LIMIT 1
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_boards_one_default_idx`
ON `workspace_boards` (`workspace_id`)
WHERE `is_default` = 1;
--> statement-breakpoint
CREATE TABLE `workspace_runtime_events` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `sub_chat_id` text,
  `stream_kind` text NOT NULL,
  `stream_id` text NOT NULL,
  `event_type` text NOT NULL,
  `sequence` integer DEFAULT 0 NOT NULL,
  `idempotency_key` text NOT NULL,
  `payload` text DEFAULT '{}' NOT NULL,
  `occurred_at` integer NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`sub_chat_id`) REFERENCES `sub_chats`(`id`) ON UPDATE no action ON DELETE set null,
  CONSTRAINT `workspace_runtime_events_stream_kind_check`
    CHECK (`stream_kind` IN ('turn', 'run', 'cloud'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_runtime_events_idempotency_idx`
ON `workspace_runtime_events` (`workspace_id`, `idempotency_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_runtime_events_stream_sequence_idx`
ON `workspace_runtime_events`
(`workspace_id`, `stream_kind`, `stream_id`, `sequence`);
--> statement-breakpoint
CREATE INDEX `workspace_runtime_events_workspace_occurred_idx`
ON `workspace_runtime_events` (`workspace_id`, `occurred_at`);
--> statement-breakpoint
CREATE INDEX `workspace_runtime_events_sub_chat_idx`
ON `workspace_runtime_events` (`sub_chat_id`);
--> statement-breakpoint
CREATE TRIGGER `workspace_runtime_events_scope_guard_insert`
BEFORE INSERT ON `workspace_runtime_events`
WHEN NEW.`sub_chat_id` IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM `sub_chats`
    WHERE `id` = NEW.`sub_chat_id`
      AND `chat_id` = NEW.`workspace_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace runtime event source mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_runtime_events_append_only_update`
BEFORE UPDATE ON `workspace_runtime_events`
BEGIN
  SELECT RAISE(ABORT, 'workspace runtime events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_runtime_events_append_only_delete`
BEFORE DELETE ON `workspace_runtime_events`
WHEN EXISTS (
  SELECT 1 FROM `chats` WHERE `id` = OLD.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'workspace runtime events are append-only');
END;
