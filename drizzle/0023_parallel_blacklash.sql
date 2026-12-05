CREATE TABLE `workspace_legacy_board_imports` (
	`workspace_id` text NOT NULL,
	`legacy_board_id` text NOT NULL,
	`confirmation_token` text NOT NULL,
	`board_id` text NOT NULL,
	`imported_columns` integer NOT NULL,
	`imported_objects` integer NOT NULL,
	`completed_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `legacy_board_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `workspace_boards`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_legacy_board_imports_board_idx` ON `workspace_legacy_board_imports` (`board_id`);--> statement-breakpoint
ALTER TABLE `workspace_extraction_jobs` ADD `engine` text DEFAULT 'claude' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspace_extraction_jobs` ADD `user_text` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspace_extraction_jobs` ADD `assistant_text` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspace_extraction_jobs` ADD `tool_results` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspace_extraction_jobs` ADD `turn_completed_at` integer;--> statement-breakpoint
CREATE TRIGGER `workspace_legacy_board_imports_scope_guard_insert`
BEFORE INSERT ON `workspace_legacy_board_imports`
WHEN NOT EXISTS (
  SELECT 1
  FROM `workspace_boards`
  WHERE `id` = NEW.`board_id`
    AND `workspace_id` = NEW.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'workspace board import scope mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_legacy_board_imports_scope_guard_update`
BEFORE UPDATE OF `workspace_id`, `board_id`
ON `workspace_legacy_board_imports`
WHEN NOT EXISTS (
  SELECT 1
  FROM `workspace_boards`
  WHERE `id` = NEW.`board_id`
    AND `workspace_id` = NEW.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'workspace board import scope mismatch');
END;