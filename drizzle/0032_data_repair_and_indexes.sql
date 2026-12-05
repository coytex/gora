-- 1) Append-only triggers must not block ON DELETE SET NULL of the source
--    sub-chat / run. Guard every column except the nullable FK instead.
DROP TRIGGER IF EXISTS `workspace_runtime_events_append_only_update`;
--> statement-breakpoint
CREATE TRIGGER `workspace_runtime_events_append_only_update`
BEFORE UPDATE OF `id`, `workspace_id`, `stream_kind`, `stream_id`, `event_type`,
  `sequence`, `idempotency_key`, `payload`, `occurred_at`, `created_at`
ON `workspace_runtime_events`
BEGIN
  SELECT RAISE(ABORT, 'workspace runtime events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `workspace_runtime_events_append_only_sub_chat`
BEFORE UPDATE OF `sub_chat_id` ON `workspace_runtime_events`
WHEN NEW.`sub_chat_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'workspace runtime events are append-only');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `autonomous_events_append_only_update`;
--> statement-breakpoint
CREATE TRIGGER `autonomous_events_append_only_update`
BEFORE UPDATE OF `id`, `task_id`, `workspace_id`, `sequence`, `event_type`,
  `actor`, `payload`, `created_at`
ON `autonomous_events`
BEGIN
  SELECT RAISE(ABORT, 'autonomous events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `autonomous_events_append_only_run`
BEFORE UPDATE OF `run_id` ON `autonomous_events`
WHEN NEW.`run_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'autonomous events are append-only');
END;
--> statement-breakpoint
-- Deleting a workspace cascades to autonomous_events via workspace_id before
-- the parent task row is gone; allow it once the workspace itself is deleted.
DROP TRIGGER IF EXISTS `autonomous_events_append_only_delete`;
--> statement-breakpoint
CREATE TRIGGER `autonomous_events_append_only_delete`
BEFORE DELETE ON `autonomous_events`
WHEN EXISTS (
  SELECT 1 FROM `autonomous_tasks` WHERE `id` = OLD.`task_id`
)
AND EXISTS (
  SELECT 1 FROM `chats` WHERE `id` = OLD.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'autonomous events are append-only');
END;
--> statement-breakpoint
-- 2) Repair daily-note dates produced by 0017 from second-based created_at
--    (divided by 1000 → 1970-01-xx). Must run before the timestamp repair.
UPDATE `notes`
SET `note_date` = strftime(
  '%Y-%m-%d',
  CASE WHEN `created_at` > 100000000000 THEN `created_at` / 1000 ELSE `created_at` END,
  'unixepoch',
  'localtime'
)
WHERE `note_date` LIKE '1970-%'
  AND typeof(`created_at`) IN ('integer', 'real');
--> statement-breakpoint
-- 3) Repair millisecond values written into Drizzle mode:"timestamp"
--    (seconds) columns. Seconds > 1e11 would be year 5138+.
UPDATE `projects` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `chats` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END,
  `archived_at` = CASE WHEN (typeof(`archived_at`) IN ('integer', 'real') AND `archived_at` > 100000000000) THEN CAST(`archived_at` / 1000 AS integer) ELSE `archived_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000)
   OR (typeof(`archived_at`) IN ('integer', 'real') AND `archived_at` > 100000000000);
--> statement-breakpoint
UPDATE `sub_chats` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `claude_code_credentials` SET
  `connected_at` = CASE WHEN (typeof(`connected_at`) IN ('integer', 'real') AND `connected_at` > 100000000000) THEN CAST(`connected_at` / 1000 AS integer) ELSE `connected_at` END
WHERE (typeof(`connected_at`) IN ('integer', 'real') AND `connected_at` > 100000000000);
--> statement-breakpoint
UPDATE `anthropic_accounts` SET
  `connected_at` = CASE WHEN (typeof(`connected_at`) IN ('integer', 'real') AND `connected_at` > 100000000000) THEN CAST(`connected_at` / 1000 AS integer) ELSE `connected_at` END,
  `last_used_at` = CASE WHEN (typeof(`last_used_at`) IN ('integer', 'real') AND `last_used_at` > 100000000000) THEN CAST(`last_used_at` / 1000 AS integer) ELSE `last_used_at` END
WHERE (typeof(`connected_at`) IN ('integer', 'real') AND `connected_at` > 100000000000)
   OR (typeof(`last_used_at`) IN ('integer', 'real') AND `last_used_at` > 100000000000);
--> statement-breakpoint
UPDATE `anthropic_settings` SET
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `note_folders` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `notes` SET
  `deleted_at` = CASE WHEN (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000) THEN CAST(`deleted_at` / 1000 AS integer) ELSE `deleted_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `note_templates` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `diary_folders` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `diary_entries` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `calendar_events` SET
  `start_at` = CASE WHEN (typeof(`start_at`) IN ('integer', 'real') AND `start_at` > 100000000000) THEN CAST(`start_at` / 1000 AS integer) ELSE `start_at` END,
  `end_at` = CASE WHEN (typeof(`end_at`) IN ('integer', 'real') AND `end_at` > 100000000000) THEN CAST(`end_at` / 1000 AS integer) ELSE `end_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`start_at`) IN ('integer', 'real') AND `start_at` > 100000000000)
   OR (typeof(`end_at`) IN ('integer', 'real') AND `end_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `habits` SET
  `started_at` = CASE WHEN (typeof(`started_at`) IN ('integer', 'real') AND `started_at` > 100000000000) THEN CAST(`started_at` / 1000 AS integer) ELSE `started_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`started_at`) IN ('integer', 'real') AND `started_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `habit_logs` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000);
--> statement-breakpoint
UPDATE `habit_relapses` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000);
--> statement-breakpoint
UPDATE `habit_comments` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000);
--> statement-breakpoint
UPDATE `goals` SET
  `deadline` = CASE WHEN (typeof(`deadline`) IN ('integer', 'real') AND `deadline` > 100000000000) THEN CAST(`deadline` / 1000 AS integer) ELSE `deadline` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`deadline`) IN ('integer', 'real') AND `deadline` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `finance_accounts` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `finance_transactions` SET
  `date` = CASE WHEN (typeof(`date`) IN ('integer', 'real') AND `date` > 100000000000) THEN CAST(`date` / 1000 AS integer) ELSE `date` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`date`) IN ('integer', 'real') AND `date` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `boards` SET
  `last_synced_at` = CASE WHEN (typeof(`last_synced_at`) IN ('integer', 'real') AND `last_synced_at` > 100000000000) THEN CAST(`last_synced_at` / 1000 AS integer) ELSE `last_synced_at` END,
  `remote_updated_at` = CASE WHEN (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000) THEN CAST(`remote_updated_at` / 1000 AS integer) ELSE `remote_updated_at` END,
  `deleted_at` = CASE WHEN (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000) THEN CAST(`deleted_at` / 1000 AS integer) ELSE `deleted_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`last_synced_at`) IN ('integer', 'real') AND `last_synced_at` > 100000000000)
   OR (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000)
   OR (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `board_columns` SET
  `remote_updated_at` = CASE WHEN (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000) THEN CAST(`remote_updated_at` / 1000 AS integer) ELSE `remote_updated_at` END,
  `deleted_at` = CASE WHEN (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000) THEN CAST(`deleted_at` / 1000 AS integer) ELSE `deleted_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000)
   OR (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `board_members` SET
  `remote_updated_at` = CASE WHEN (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000) THEN CAST(`remote_updated_at` / 1000 AS integer) ELSE `remote_updated_at` END
WHERE (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `board_tasks` SET
  `due_date` = CASE WHEN (typeof(`due_date`) IN ('integer', 'real') AND `due_date` > 100000000000) THEN CAST(`due_date` / 1000 AS integer) ELSE `due_date` END,
  `remote_updated_at` = CASE WHEN (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000) THEN CAST(`remote_updated_at` / 1000 AS integer) ELSE `remote_updated_at` END,
  `deleted_at` = CASE WHEN (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000) THEN CAST(`deleted_at` / 1000 AS integer) ELSE `deleted_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`due_date`) IN ('integer', 'real') AND `due_date` > 100000000000)
   OR (typeof(`remote_updated_at`) IN ('integer', 'real') AND `remote_updated_at` > 100000000000)
   OR (typeof(`deleted_at`) IN ('integer', 'real') AND `deleted_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `board_sync_outbox` SET
  `next_attempt_at` = CASE WHEN (typeof(`next_attempt_at`) IN ('integer', 'real') AND `next_attempt_at` > 100000000000) THEN CAST(`next_attempt_at` / 1000 AS integer) ELSE `next_attempt_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END
WHERE (typeof(`next_attempt_at`) IN ('integer', 'real') AND `next_attempt_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000);
--> statement-breakpoint
UPDATE `board_sync_conflicts` SET
  `detected_at` = CASE WHEN (typeof(`detected_at`) IN ('integer', 'real') AND `detected_at` > 100000000000) THEN CAST(`detected_at` / 1000 AS integer) ELSE `detected_at` END,
  `resolved_at` = CASE WHEN (typeof(`resolved_at`) IN ('integer', 'real') AND `resolved_at` > 100000000000) THEN CAST(`resolved_at` / 1000 AS integer) ELSE `resolved_at` END
WHERE (typeof(`detected_at`) IN ('integer', 'real') AND `detected_at` > 100000000000)
   OR (typeof(`resolved_at`) IN ('integer', 'real') AND `resolved_at` > 100000000000);
--> statement-breakpoint
UPDATE `chat_modes` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `memory_nodes` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `memory_edges` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000);
--> statement-breakpoint
UPDATE `agent_experiences` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000);
--> statement-breakpoint
UPDATE `people` SET
  `last_contact_at` = CASE WHEN (typeof(`last_contact_at`) IN ('integer', 'real') AND `last_contact_at` > 100000000000) THEN CAST(`last_contact_at` / 1000 AS integer) ELSE `last_contact_at` END,
  `next_follow_up_at` = CASE WHEN (typeof(`next_follow_up_at`) IN ('integer', 'real') AND `next_follow_up_at` > 100000000000) THEN CAST(`next_follow_up_at` / 1000 AS integer) ELSE `next_follow_up_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`last_contact_at`) IN ('integer', 'real') AND `last_contact_at` > 100000000000)
   OR (typeof(`next_follow_up_at`) IN ('integer', 'real') AND `next_follow_up_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `person_links` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
UPDATE `person_interactions` SET
  `happened_at` = CASE WHEN (typeof(`happened_at`) IN ('integer', 'real') AND `happened_at` > 100000000000) THEN CAST(`happened_at` / 1000 AS integer) ELSE `happened_at` END,
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END
WHERE (typeof(`happened_at`) IN ('integer', 'real') AND `happened_at` > 100000000000)
   OR (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000);
--> statement-breakpoint
UPDATE `person_board_items` SET
  `created_at` = CASE WHEN (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000) THEN CAST(`created_at` / 1000 AS integer) ELSE `created_at` END,
  `updated_at` = CASE WHEN (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000) THEN CAST(`updated_at` / 1000 AS integer) ELSE `updated_at` END
WHERE (typeof(`created_at`) IN ('integer', 'real') AND `created_at` > 100000000000)
   OR (typeof(`updated_at`) IN ('integer', 'real') AND `updated_at` > 100000000000);
--> statement-breakpoint
-- 4) 0015 promoted every chat named "Main" to the Hub. Only the Home project
--    (userData/home, created by chats.ensureMain) owns Hub rows.
UPDATE `chats`
SET `kind` = 'workspace'
WHERE `kind` = 'hub'
  AND `project_id` NOT IN (
    SELECT `id` FROM `projects`
    WHERE `name` = 'Home'
      AND (`path` LIKE '%/home' OR `path` LIKE '%\home')
  );
--> statement-breakpoint
-- 5) Indexes for hot queries and FK columns.
CREATE INDEX IF NOT EXISTS `sub_chats_chat_id_created_idx` ON `sub_chats` (`chat_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `chats_project_id_idx` ON `chats` (`project_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `diary_entries_created_at_idx` ON `diary_entries` (`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `workspace_extraction_jobs_status_created_idx` ON `workspace_extraction_jobs` (`status`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `workspace_runtime_events_stream_event_idx` ON `workspace_runtime_events` (`stream_kind`, `event_type`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `autonomous_tasks_workspace_created_idx` ON `autonomous_tasks` (`workspace_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `autonomous_checkpoints_run_idx` ON `autonomous_checkpoints` (`run_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `autonomous_events_run_idx` ON `autonomous_events` (`run_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `autonomous_approvals_run_idx` ON `autonomous_approvals` (`run_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `workspace_memory_recall_cache_binding_idx` ON `workspace_memory_recall_cache` (`binding_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `workspace_memory_capture_outbox_binding_idx` ON `workspace_memory_capture_outbox` (`binding_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `board_tasks_due_date_idx` ON `board_tasks` (`due_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `memory_nodes_updated_at_idx` ON `memory_nodes` (`updated_at`);
--> statement-breakpoint
-- 6) notes_fts: rebuild once and keep it in sync with triggers keyed by the
--    notes rowid (note_id stays for joins). Soft-deleted notes are not indexed.
DROP TABLE IF EXISTS `notes_fts`;
--> statement-breakpoint
CREATE VIRTUAL TABLE `notes_fts` USING fts5(
	`note_id` UNINDEXED,
	`title`,
	`content`
);
--> statement-breakpoint
INSERT INTO `notes_fts` (`rowid`, `note_id`, `title`, `content`)
SELECT `rowid`, `id`, `title`, `content` FROM `notes` WHERE `deleted_at` IS NULL;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_after_insert`
AFTER INSERT ON `notes`
WHEN NEW.`deleted_at` IS NULL
BEGIN
  INSERT INTO `notes_fts` (`rowid`, `note_id`, `title`, `content`)
  VALUES (NEW.`rowid`, NEW.`id`, NEW.`title`, NEW.`content`);
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_after_update`
AFTER UPDATE OF `id`, `title`, `content`, `deleted_at` ON `notes`
BEGIN
  DELETE FROM `notes_fts` WHERE `rowid` = OLD.`rowid`;
  INSERT INTO `notes_fts` (`rowid`, `note_id`, `title`, `content`)
  SELECT NEW.`rowid`, NEW.`id`, NEW.`title`, NEW.`content`
  WHERE NEW.`deleted_at` IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_after_delete`
AFTER DELETE ON `notes`
BEGIN
  DELETE FROM `notes_fts` WHERE `rowid` = OLD.`rowid`;
END;
--> statement-breakpoint
-- 7) The startup diary←journal backfill is one-time; existing databases have
--    already run it, so mark it done (user-deleted entries must stay deleted).
INSERT OR IGNORE INTO `hub_runtime` (`key`, `value`) VALUES ('db:diary_journal_backfill_v1', 'done');
