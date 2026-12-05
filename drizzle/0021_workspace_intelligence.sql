CREATE TABLE `workspace_objects` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`source_sub_chat_id` text,
	`source_turn_id` text,
	`source_tool_result_id` text,
	`source_excerpt` text,
	`confidence` real,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_sub_chat_id`) REFERENCES `sub_chats`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `workspace_objects_type_status_check` CHECK (
		(`type` = 'task' AND `status` IN ('open', 'in_progress', 'blocked', 'done', 'archived')) OR
		(`type` = 'decision' AND `status` IN ('proposed', 'accepted', 'superseded', 'archived')) OR
		(`type` = 'risk' AND `status` IN ('open', 'mitigated', 'accepted', 'archived')) OR
		(`type` = 'milestone' AND `status` IN ('planned', 'reached', 'missed', 'archived')) OR
		(`type` = 'note' AND `status` IN ('active', 'archived')) OR
		(`type` = 'file' AND `status` IN ('active', 'missing', 'archived')) OR
		(`type` = 'link' AND `status` IN ('active', 'archived')) OR
		(`type` = 'next_action' AND `status` IN ('pending', 'in_progress', 'done', 'archived')) OR
		(`type` = 'agent_output' AND `status` IN ('available', 'archived'))
	)
);
--> statement-breakpoint
CREATE INDEX `workspace_objects_workspace_type_idx` ON `workspace_objects` (`workspace_id`,`type`);
--> statement-breakpoint
CREATE INDEX `workspace_objects_workspace_status_idx` ON `workspace_objects` (`workspace_id`,`status`);
--> statement-breakpoint
CREATE INDEX `workspace_objects_source_sub_chat_idx` ON `workspace_objects` (`source_sub_chat_id`);
--> statement-breakpoint
CREATE TABLE `workspace_suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`type` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`target_object_id` text,
	`source_sub_chat_id` text NOT NULL,
	`source_turn_id` text NOT NULL,
	`source_tool_result_id` text,
	`source_excerpt` text NOT NULL,
	`confidence` real NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`resolved_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_object_id`) REFERENCES `workspace_objects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_sub_chat_id`) REFERENCES `sub_chats`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `workspace_suggestions_source_excerpt_check` CHECK (length(trim(`source_excerpt`)) > 0)
);
--> statement-breakpoint
CREATE INDEX `workspace_suggestions_workspace_type_idx` ON `workspace_suggestions` (`workspace_id`,`type`);
--> statement-breakpoint
CREATE INDEX `workspace_suggestions_workspace_status_idx` ON `workspace_suggestions` (`workspace_id`,`status`);
--> statement-breakpoint
CREATE INDEX `workspace_suggestions_source_sub_chat_idx` ON `workspace_suggestions` (`source_sub_chat_id`);
--> statement-breakpoint
CREATE INDEX `workspace_suggestions_target_object_idx` ON `workspace_suggestions` (`target_object_id`);
--> statement-breakpoint
CREATE TABLE `workspace_extraction_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_sub_chat_id` text NOT NULL,
	`source_turn_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`started_at` integer,
	`completed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_sub_chat_id`) REFERENCES `sub_chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_extraction_jobs_idempotency_idx` ON `workspace_extraction_jobs` (`workspace_id`,`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `workspace_extraction_jobs_workspace_status_idx` ON `workspace_extraction_jobs` (`workspace_id`,`status`);
--> statement-breakpoint
CREATE INDEX `workspace_extraction_jobs_source_sub_chat_idx` ON `workspace_extraction_jobs` (`source_sub_chat_id`);
--> statement-breakpoint
CREATE TABLE `workspace_activity` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`action` text NOT NULL,
	`actor` text DEFAULT 'user' NOT NULL,
	`object_id` text,
	`suggestion_id` text,
	`source_sub_chat_id` text,
	`source_turn_id` text,
	`source_tool_result_id` text,
	`object_revision` integer,
	`detail` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`object_id`) REFERENCES `workspace_objects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`suggestion_id`) REFERENCES `workspace_suggestions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_sub_chat_id`) REFERENCES `sub_chats`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `workspace_activity_workspace_action_idx` ON `workspace_activity` (`workspace_id`,`action`);
--> statement-breakpoint
CREATE INDEX `workspace_activity_workspace_created_at_idx` ON `workspace_activity` (`workspace_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `workspace_activity_source_sub_chat_idx` ON `workspace_activity` (`source_sub_chat_id`);
--> statement-breakpoint
CREATE INDEX `workspace_activity_object_idx` ON `workspace_activity` (`object_id`);
--> statement-breakpoint
CREATE INDEX `workspace_activity_suggestion_idx` ON `workspace_activity` (`suggestion_id`);
--> statement-breakpoint
CREATE TRIGGER `workspace_objects_workspace_immutable`
BEFORE UPDATE OF `workspace_id` ON `workspace_objects`
WHEN NEW.`workspace_id` IS NOT OLD.`workspace_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace object identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_suggestions_workspace_immutable`
BEFORE UPDATE OF `workspace_id` ON `workspace_suggestions`
WHEN NEW.`workspace_id` IS NOT OLD.`workspace_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace suggestion identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_extraction_jobs_workspace_immutable`
BEFORE UPDATE OF `workspace_id` ON `workspace_extraction_jobs`
WHEN NEW.`workspace_id` IS NOT OLD.`workspace_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace extraction job identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_activity_workspace_immutable`
BEFORE UPDATE OF `workspace_id` ON `workspace_activity`
WHEN NEW.`workspace_id` IS NOT OLD.`workspace_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace activity identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `sub_chats_workspace_intelligence_guard_update`
BEFORE UPDATE OF `chat_id` ON `sub_chats`
WHEN NEW.`chat_id` IS NOT OLD.`chat_id`
  AND (
    EXISTS (
      SELECT 1 FROM `workspace_objects`
      WHERE `source_sub_chat_id` = OLD.`id`
        AND `workspace_id` IS NOT NEW.`chat_id`
    )
    OR EXISTS (
      SELECT 1 FROM `workspace_suggestions`
      WHERE `source_sub_chat_id` = OLD.`id`
        AND `workspace_id` IS NOT NEW.`chat_id`
    )
    OR EXISTS (
      SELECT 1 FROM `workspace_extraction_jobs`
      WHERE `source_sub_chat_id` = OLD.`id`
        AND `workspace_id` IS NOT NEW.`chat_id`
    )
    OR EXISTS (
      SELECT 1 FROM `workspace_activity`
      WHERE `source_sub_chat_id` = OLD.`id`
        AND `workspace_id` IS NOT NEW.`chat_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace source thread parent mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_objects_workspace_guard_insert`
BEFORE INSERT ON `workspace_objects`
WHEN NEW.`source_sub_chat_id` IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM `sub_chats`
    WHERE `id` = NEW.`source_sub_chat_id`
      AND `chat_id` = NEW.`workspace_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace object source mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_objects_workspace_guard_update`
BEFORE UPDATE OF `workspace_id`, `source_sub_chat_id` ON `workspace_objects`
WHEN NEW.`source_sub_chat_id` IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM `sub_chats`
    WHERE `id` = NEW.`source_sub_chat_id`
      AND `chat_id` = NEW.`workspace_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace object source mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_suggestions_workspace_guard_insert`
BEFORE INSERT ON `workspace_suggestions`
WHEN NOT EXISTS (
    SELECT 1 FROM `sub_chats`
    WHERE `id` = NEW.`source_sub_chat_id`
      AND `chat_id` = NEW.`workspace_id`
  )
  OR (
    NEW.`target_object_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `workspace_objects`
      WHERE `id` = NEW.`target_object_id`
        AND `workspace_id` = NEW.`workspace_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace suggestion reference mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_suggestions_workspace_guard_update`
BEFORE UPDATE OF `workspace_id`, `source_sub_chat_id`, `target_object_id` ON `workspace_suggestions`
WHEN NOT EXISTS (
    SELECT 1 FROM `sub_chats`
    WHERE `id` = NEW.`source_sub_chat_id`
      AND `chat_id` = NEW.`workspace_id`
  )
  OR (
    NEW.`target_object_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `workspace_objects`
      WHERE `id` = NEW.`target_object_id`
        AND `workspace_id` = NEW.`workspace_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace suggestion reference mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_extraction_jobs_workspace_guard_insert`
BEFORE INSERT ON `workspace_extraction_jobs`
WHEN NOT EXISTS (
  SELECT 1 FROM `sub_chats`
  WHERE `id` = NEW.`source_sub_chat_id`
    AND `chat_id` = NEW.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'workspace extraction source mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_extraction_jobs_workspace_guard_update`
BEFORE UPDATE OF `workspace_id`, `source_sub_chat_id` ON `workspace_extraction_jobs`
WHEN NOT EXISTS (
  SELECT 1 FROM `sub_chats`
  WHERE `id` = NEW.`source_sub_chat_id`
    AND `chat_id` = NEW.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'workspace extraction source mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_activity_workspace_guard_insert`
BEFORE INSERT ON `workspace_activity`
WHEN (
    NEW.`source_sub_chat_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `sub_chats`
      WHERE `id` = NEW.`source_sub_chat_id`
        AND `chat_id` = NEW.`workspace_id`
    )
  )
  OR (
    NEW.`object_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `workspace_objects`
      WHERE `id` = NEW.`object_id`
        AND `workspace_id` = NEW.`workspace_id`
    )
  )
  OR (
    NEW.`suggestion_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `workspace_suggestions`
      WHERE `id` = NEW.`suggestion_id`
        AND `workspace_id` = NEW.`workspace_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace activity reference mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_activity_workspace_guard_update`
BEFORE UPDATE OF `workspace_id`, `source_sub_chat_id`, `object_id`, `suggestion_id` ON `workspace_activity`
WHEN (
    NEW.`source_sub_chat_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `sub_chats`
      WHERE `id` = NEW.`source_sub_chat_id`
        AND `chat_id` = NEW.`workspace_id`
    )
  )
  OR (
    NEW.`object_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `workspace_objects`
      WHERE `id` = NEW.`object_id`
        AND `workspace_id` = NEW.`workspace_id`
    )
  )
  OR (
    NEW.`suggestion_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM `workspace_suggestions`
      WHERE `id` = NEW.`suggestion_id`
        AND `workspace_id` = NEW.`workspace_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace activity reference mismatch');
END;
