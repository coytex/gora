CREATE TABLE `workspace_board_columns` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`title` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`object_status` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `workspace_boards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `workspace_board_columns_board_position_idx` ON `workspace_board_columns` (`board_id`,`position`);--> statement-breakpoint
CREATE TABLE `workspace_board_edges` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`source_object_id` text NOT NULL,
	`target_object_id` text NOT NULL,
	`kind` text DEFAULT 'relates_to' NOT NULL,
	`label` text,
	`data` text DEFAULT '{}' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `workspace_boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_object_id`) REFERENCES `workspace_objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_object_id`) REFERENCES `workspace_objects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "workspace_board_edges_distinct_endpoints_check" CHECK("workspace_board_edges"."source_object_id" <> "workspace_board_edges"."target_object_id")
);
--> statement-breakpoint
CREATE INDEX `workspace_board_edges_board_idx` ON `workspace_board_edges` (`board_id`);--> statement-breakpoint
CREATE INDEX `workspace_board_edges_source_idx` ON `workspace_board_edges` (`source_object_id`);--> statement-breakpoint
CREATE INDEX `workspace_board_edges_target_idx` ON `workspace_board_edges` (`target_object_id`);--> statement-breakpoint
CREATE TABLE `workspace_board_placements` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`object_id` text NOT NULL,
	`column_id` text,
	`canvas_x` real DEFAULT 0 NOT NULL,
	`canvas_y` real DEFAULT 0 NOT NULL,
	`width` real DEFAULT 240 NOT NULL,
	`height` real DEFAULT 120 NOT NULL,
	`sort_order` real DEFAULT 0 NOT NULL,
	`group_id` text,
	`z_index` integer DEFAULT 0 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `workspace_boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`object_id`) REFERENCES `workspace_objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`column_id`) REFERENCES `workspace_board_columns`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`group_id`) REFERENCES `workspace_board_placements`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "workspace_board_placements_size_check" CHECK("workspace_board_placements"."width" > 0 AND "workspace_board_placements"."height" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_board_placements_board_object_idx` ON `workspace_board_placements` (`board_id`,`object_id`);--> statement-breakpoint
CREATE INDEX `workspace_board_placements_board_order_idx` ON `workspace_board_placements` (`board_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `workspace_board_placements_column_order_idx` ON `workspace_board_placements` (`column_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `workspace_board_placements_group_idx` ON `workspace_board_placements` (`group_id`);--> statement-breakpoint
CREATE TABLE `workspace_boards` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`position` integer DEFAULT 0 NOT NULL,
	`viewport_x` real DEFAULT 0 NOT NULL,
	`viewport_y` real DEFAULT 0 NOT NULL,
	`viewport_zoom` real DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "workspace_boards_viewport_zoom_check" CHECK("workspace_boards"."viewport_zoom" > 0)
);
--> statement-breakpoint
CREATE INDEX `workspace_boards_workspace_position_idx` ON `workspace_boards` (`workspace_id`,`position`);
--> statement-breakpoint
CREATE TRIGGER `workspace_boards_workspace_immutable`
BEFORE UPDATE OF `workspace_id` ON `workspace_boards`
WHEN NEW.`workspace_id` IS NOT OLD.`workspace_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace board identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_columns_board_immutable`
BEFORE UPDATE OF `board_id` ON `workspace_board_columns`
WHEN NEW.`board_id` IS NOT OLD.`board_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace board column identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_placements_identity_immutable`
BEFORE UPDATE OF `board_id`, `object_id` ON `workspace_board_placements`
WHEN NEW.`board_id` IS NOT OLD.`board_id`
  OR NEW.`object_id` IS NOT OLD.`object_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace board placement identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_placements_scope_guard_insert`
BEFORE INSERT ON `workspace_board_placements`
WHEN NOT EXISTS (
    SELECT 1
    FROM `workspace_boards` AS board
    JOIN `workspace_objects` AS object
      ON object.`workspace_id` = board.`workspace_id`
    WHERE board.`id` = NEW.`board_id`
      AND object.`id` = NEW.`object_id`
  )
  OR (
    NEW.`column_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM `workspace_board_columns`
      WHERE `id` = NEW.`column_id`
        AND `board_id` = NEW.`board_id`
    )
  )
  OR (
    NEW.`group_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM `workspace_board_placements`
      WHERE `id` = NEW.`group_id`
        AND `board_id` = NEW.`board_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace board placement scope mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_placements_scope_guard_update`
BEFORE UPDATE OF `board_id`, `object_id`, `column_id`, `group_id`
ON `workspace_board_placements`
WHEN NOT EXISTS (
    SELECT 1
    FROM `workspace_boards` AS board
    JOIN `workspace_objects` AS object
      ON object.`workspace_id` = board.`workspace_id`
    WHERE board.`id` = NEW.`board_id`
      AND object.`id` = NEW.`object_id`
  )
  OR (
    NEW.`column_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM `workspace_board_columns`
      WHERE `id` = NEW.`column_id`
        AND `board_id` = NEW.`board_id`
    )
  )
  OR (
    NEW.`group_id` IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM `workspace_board_placements`
      WHERE `id` = NEW.`group_id`
        AND `board_id` = NEW.`board_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace board placement scope mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_edges_identity_immutable`
BEFORE UPDATE OF `board_id`, `source_object_id`, `target_object_id`
ON `workspace_board_edges`
WHEN NEW.`board_id` IS NOT OLD.`board_id`
  OR NEW.`source_object_id` IS NOT OLD.`source_object_id`
  OR NEW.`target_object_id` IS NOT OLD.`target_object_id`
BEGIN
  SELECT RAISE(ABORT, 'workspace board edge identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_edges_scope_guard_insert`
BEFORE INSERT ON `workspace_board_edges`
WHEN NOT EXISTS (
    SELECT 1
    FROM `workspace_board_placements`
    WHERE `board_id` = NEW.`board_id`
      AND `object_id` = NEW.`source_object_id`
  )
  OR NOT EXISTS (
    SELECT 1
    FROM `workspace_board_placements`
    WHERE `board_id` = NEW.`board_id`
      AND `object_id` = NEW.`target_object_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace board edge placement mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_edges_scope_guard_update`
BEFORE UPDATE OF `board_id`, `source_object_id`, `target_object_id`
ON `workspace_board_edges`
WHEN NOT EXISTS (
    SELECT 1
    FROM `workspace_board_placements`
    WHERE `board_id` = NEW.`board_id`
      AND `object_id` = NEW.`source_object_id`
  )
  OR NOT EXISTS (
    SELECT 1
    FROM `workspace_board_placements`
    WHERE `board_id` = NEW.`board_id`
      AND `object_id` = NEW.`target_object_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'workspace board edge placement mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_board_placements_edge_cleanup_delete`
AFTER DELETE ON `workspace_board_placements`
BEGIN
  DELETE FROM `workspace_board_edges`
  WHERE `board_id` = OLD.`board_id`
    AND (
      `source_object_id` = OLD.`object_id`
      OR `target_object_id` = OLD.`object_id`
    );
END;