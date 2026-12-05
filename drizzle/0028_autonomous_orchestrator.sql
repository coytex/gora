CREATE TABLE `autonomous_tasks` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `goal` text NOT NULL,
  `acceptance_criteria` text DEFAULT '[]' NOT NULL,
  `engine` text NOT NULL,
  `permission_policy` text NOT NULL,
  `status` text DEFAULT 'queued' NOT NULL,
  `plan` text,
  `plan_approved_at` integer,
  `unrestricted_acknowledged_at` integer,
  `unrestricted_scope` text,
  `worktree_path` text,
  `max_concurrency` integer DEFAULT 1 NOT NULL,
  `deadline_at` integer,
  `token_budget` integer,
  `cost_budget_micros` integer,
  `max_runs` integer,
  `tokens_used` integer DEFAULT 0 NOT NULL,
  `cost_used_micros` integer DEFAULT 0 NOT NULL,
  `run_count` integer DEFAULT 0 NOT NULL,
  `retry_max_attempts` integer DEFAULT 3 NOT NULL,
  `retry_base_delay_ms` integer DEFAULT 1000 NOT NULL,
  `retry_max_delay_ms` integer DEFAULT 60000 NOT NULL,
  `consecutive_failures` integer DEFAULT 0 NOT NULL,
  `next_attempt_at` integer,
  `current_run_id` text,
  `current_checkpoint_id` text,
  `last_error` text,
  `revision` integer DEFAULT 1 NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `started_at` integer,
  `completed_at` integer,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `autonomous_tasks_engine_check`
    CHECK (`engine` IN ('claude', 'codex', 'acp')),
  CONSTRAINT `autonomous_tasks_policy_check`
    CHECK (`permission_policy` IN ('guarded', 'plan-approved', 'unrestricted')),
  CONSTRAINT `autonomous_tasks_status_check`
    CHECK (`status` IN (
      'queued', 'running', 'verifying', 'backoff', 'paused',
      'awaiting_approval', 'blocked', 'completed', 'failed', 'stopped'
    )),
  CONSTRAINT `autonomous_tasks_acceptance_json_check`
    CHECK (json_valid(`acceptance_criteria`)),
  CONSTRAINT `autonomous_tasks_plan_json_check`
    CHECK (`plan` IS NULL OR json_valid(`plan`)),
  CONSTRAINT `autonomous_tasks_limits_check`
    CHECK (
      `max_concurrency` > 0 AND
      `retry_max_attempts` >= 0 AND
      `retry_base_delay_ms` >= 0 AND
      `retry_max_delay_ms` >= `retry_base_delay_ms` AND
      (`token_budget` IS NULL OR `token_budget` > 0) AND
      (`cost_budget_micros` IS NULL OR `cost_budget_micros` > 0) AND
      (`max_runs` IS NULL OR `max_runs` > 0)
    ),
  CONSTRAINT `autonomous_tasks_unrestricted_ack_check`
    CHECK (
      `permission_policy` <> 'unrestricted' OR
      (`unrestricted_acknowledged_at` IS NOT NULL AND
       length(trim(COALESCE(`unrestricted_scope`, ''))) > 0)
    )
);
--> statement-breakpoint
CREATE INDEX `autonomous_tasks_workspace_status_idx`
ON `autonomous_tasks` (`workspace_id`, `status`, `updated_at`);
--> statement-breakpoint
CREATE INDEX `autonomous_tasks_schedule_idx`
ON `autonomous_tasks` (`status`, `next_attempt_at`, `created_at`);
--> statement-breakpoint
CREATE TABLE `autonomous_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `task_id` text NOT NULL,
  `workspace_id` text NOT NULL,
  `sequence` integer NOT NULL,
  `engine` text NOT NULL,
  `status` text DEFAULT 'running' NOT NULL,
  `session_id` text,
  `resumed_from_session_id` text,
  `output` text DEFAULT '' NOT NULL,
  `normalized_result` text,
  `tool_trace` text DEFAULT '[]' NOT NULL,
  `evidence` text DEFAULT '[]' NOT NULL,
  `input_tokens` integer DEFAULT 0 NOT NULL,
  `output_tokens` integer DEFAULT 0 NOT NULL,
  `cost_micros` integer DEFAULT 0 NOT NULL,
  `failure_kind` text,
  `error` text,
  `revision` integer DEFAULT 1 NOT NULL,
  `started_at` integer NOT NULL,
  `heartbeat_at` integer NOT NULL,
  `completed_at` integer,
  FOREIGN KEY (`task_id`) REFERENCES `autonomous_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `autonomous_runs_status_check`
    CHECK (`status` IN ('running', 'verifying', 'completed', 'blocked', 'failed', 'cancelled', 'crashed')),
  CONSTRAINT `autonomous_runs_json_check`
    CHECK (
      (`normalized_result` IS NULL OR json_valid(`normalized_result`)) AND
      json_valid(`tool_trace`) AND json_valid(`evidence`)
    )
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autonomous_runs_task_sequence_idx`
ON `autonomous_runs` (`task_id`, `sequence`);
--> statement-breakpoint
CREATE INDEX `autonomous_runs_workspace_status_idx`
ON `autonomous_runs` (`workspace_id`, `status`, `started_at`);
--> statement-breakpoint
CREATE TABLE `autonomous_checkpoints` (
  `id` text PRIMARY KEY NOT NULL,
  `task_id` text NOT NULL,
  `run_id` text,
  `workspace_id` text NOT NULL,
  `sequence` integer NOT NULL,
  `kind` text NOT NULL,
  `summary` text NOT NULL,
  `state` text DEFAULT '{}' NOT NULL,
  `evidence` text DEFAULT '[]' NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`task_id`) REFERENCES `autonomous_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`run_id`) REFERENCES `autonomous_runs`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `autonomous_checkpoints_kind_check`
    CHECK (`kind` IN ('run', 'verification', 'recovery', 'control')),
  CONSTRAINT `autonomous_checkpoints_json_check`
    CHECK (json_valid(`state`) AND json_valid(`evidence`))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autonomous_checkpoints_task_sequence_idx`
ON `autonomous_checkpoints` (`task_id`, `sequence`);
--> statement-breakpoint
CREATE INDEX `autonomous_checkpoints_workspace_created_idx`
ON `autonomous_checkpoints` (`workspace_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `autonomous_events` (
  `id` text PRIMARY KEY NOT NULL,
  `task_id` text NOT NULL,
  `run_id` text,
  `workspace_id` text NOT NULL,
  `sequence` integer NOT NULL,
  `event_type` text NOT NULL,
  `actor` text DEFAULT 'system' NOT NULL,
  `payload` text DEFAULT '{}' NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`task_id`) REFERENCES `autonomous_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`run_id`) REFERENCES `autonomous_runs`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `autonomous_events_payload_json_check`
    CHECK (json_valid(`payload`))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autonomous_events_task_sequence_idx`
ON `autonomous_events` (`task_id`, `sequence`);
--> statement-breakpoint
CREATE INDEX `autonomous_events_workspace_created_idx`
ON `autonomous_events` (`workspace_id`, `created_at`);
--> statement-breakpoint
CREATE TRIGGER `autonomous_events_append_only_update`
BEFORE UPDATE ON `autonomous_events`
BEGIN
  SELECT RAISE(ABORT, 'autonomous events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `autonomous_events_append_only_delete`
BEFORE DELETE ON `autonomous_events`
WHEN EXISTS (
  SELECT 1 FROM `autonomous_tasks` WHERE `id` = OLD.`task_id`
)
BEGIN
  SELECT RAISE(ABORT, 'autonomous events are append-only');
END;
--> statement-breakpoint
CREATE TABLE `autonomous_approvals` (
  `id` text PRIMARY KEY NOT NULL,
  `task_id` text NOT NULL,
  `run_id` text,
  `workspace_id` text NOT NULL,
  `kind` text NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `fingerprint` text NOT NULL,
  `summary` text NOT NULL,
  `scope` text NOT NULL,
  `risk` text DEFAULT 'dangerous' NOT NULL,
  `details` text DEFAULT '{}' NOT NULL,
  `requested_at` integer NOT NULL,
  `resolved_at` integer,
  `resolved_by` text,
  `consumed_at` integer,
  `revision` integer DEFAULT 1 NOT NULL,
  FOREIGN KEY (`task_id`) REFERENCES `autonomous_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`run_id`) REFERENCES `autonomous_runs`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `autonomous_approvals_kind_check`
    CHECK (`kind` IN ('tool', 'plan', 'unrestricted')),
  CONSTRAINT `autonomous_approvals_status_check`
    CHECK (`status` IN ('pending', 'approved', 'denied', 'cancelled')),
  CONSTRAINT `autonomous_approvals_details_json_check`
    CHECK (json_valid(`details`))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autonomous_approvals_fingerprint_idx`
ON `autonomous_approvals` (`task_id`, `kind`, `fingerprint`);
--> statement-breakpoint
CREATE INDEX `autonomous_approvals_workspace_status_idx`
ON `autonomous_approvals` (`workspace_id`, `status`, `requested_at`);
--> statement-breakpoint
CREATE TABLE `autonomous_leases` (
  `task_id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `owner_id` text NOT NULL,
  `lease_token` text NOT NULL,
  `acquired_at` integer NOT NULL,
  `heartbeat_at` integer NOT NULL,
  `expires_at` integer NOT NULL,
  FOREIGN KEY (`task_id`) REFERENCES `autonomous_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `autonomous_leases_expiry_check`
    CHECK (`expires_at` > `heartbeat_at`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autonomous_leases_token_idx`
ON `autonomous_leases` (`lease_token`);
--> statement-breakpoint
CREATE INDEX `autonomous_leases_expiry_idx`
ON `autonomous_leases` (`expires_at`);
--> statement-breakpoint
CREATE TRIGGER `autonomous_runs_scope_guard_insert`
BEFORE INSERT ON `autonomous_runs`
WHEN NOT EXISTS (
  SELECT 1 FROM `autonomous_tasks`
  WHERE `id` = NEW.`task_id` AND `workspace_id` = NEW.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'autonomous run workspace mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `autonomous_checkpoints_scope_guard_insert`
BEFORE INSERT ON `autonomous_checkpoints`
WHEN NOT EXISTS (
  SELECT 1 FROM `autonomous_tasks`
  WHERE `id` = NEW.`task_id` AND `workspace_id` = NEW.`workspace_id`
) OR (
  NEW.`run_id` IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM `autonomous_runs`
    WHERE `id` = NEW.`run_id`
      AND `task_id` = NEW.`task_id`
      AND `workspace_id` = NEW.`workspace_id`
  )
)
BEGIN
  SELECT RAISE(ABORT, 'autonomous checkpoint workspace mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `autonomous_events_scope_guard_insert`
BEFORE INSERT ON `autonomous_events`
WHEN NOT EXISTS (
  SELECT 1 FROM `autonomous_tasks`
  WHERE `id` = NEW.`task_id` AND `workspace_id` = NEW.`workspace_id`
) OR (
  NEW.`run_id` IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM `autonomous_runs`
    WHERE `id` = NEW.`run_id`
      AND `task_id` = NEW.`task_id`
      AND `workspace_id` = NEW.`workspace_id`
  )
)
BEGIN
  SELECT RAISE(ABORT, 'autonomous event workspace mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `autonomous_approvals_scope_guard_insert`
BEFORE INSERT ON `autonomous_approvals`
WHEN NOT EXISTS (
  SELECT 1 FROM `autonomous_tasks`
  WHERE `id` = NEW.`task_id` AND `workspace_id` = NEW.`workspace_id`
) OR (
  NEW.`run_id` IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM `autonomous_runs`
    WHERE `id` = NEW.`run_id`
      AND `task_id` = NEW.`task_id`
      AND `workspace_id` = NEW.`workspace_id`
  )
)
BEGIN
  SELECT RAISE(ABORT, 'autonomous approval workspace mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `autonomous_leases_scope_guard_insert`
BEFORE INSERT ON `autonomous_leases`
WHEN NOT EXISTS (
  SELECT 1 FROM `autonomous_tasks`
  WHERE `id` = NEW.`task_id` AND `workspace_id` = NEW.`workspace_id`
)
BEGIN
  SELECT RAISE(ABORT, 'autonomous lease workspace mismatch');
END;
