CREATE TABLE `workspace_memory_bindings` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `endpoint` text NOT NULL,
  `ownership_mode` text NOT NULL,
  `gateway_version` text,
  `team_id` text NOT NULL,
  `task_id` text NOT NULL,
  `agent_id` text NOT NULL,
  `user_id` text NOT NULL,
  `team_name` text,
  `task_title` text,
  `agent_name` text,
  `username` text,
  `status` text DEFAULT 'pending' NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `last_synced_at` integer,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `workspace_memory_bindings_ownership_check`
    CHECK (`ownership_mode` IN ('external', 'managed')),
  CONSTRAINT `workspace_memory_bindings_status_check`
    CHECK (`status` IN ('pending', 'active', 'disconnected', 'error')),
  CONSTRAINT `workspace_memory_bindings_endpoint_check`
    CHECK (length(trim(`endpoint`)) > 0),
  CONSTRAINT `workspace_memory_bindings_ids_check`
    CHECK (
      length(trim(`team_id`)) > 0 AND
      length(trim(`task_id`)) > 0 AND
      length(trim(`agent_id`)) > 0 AND
      length(trim(`user_id`)) > 0
    )
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_memory_bindings_workspace_idx`
ON `workspace_memory_bindings` (`workspace_id`);
--> statement-breakpoint
CREATE TABLE `workspace_memory_recall_cache` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `binding_id` text,
  `cache_key` text NOT NULL,
  `query` text,
  `payload` text DEFAULT '{}' NOT NULL,
  `stale` integer DEFAULT 1 NOT NULL,
  `fetched_at` integer,
  `stale_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`binding_id`) REFERENCES `workspace_memory_bindings`(`id`) ON UPDATE no action ON DELETE set null,
  CONSTRAINT `workspace_memory_recall_cache_json_check`
    CHECK (json_valid(`payload`)),
  CONSTRAINT `workspace_memory_recall_cache_stale_check`
    CHECK (`stale` IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_memory_recall_cache_scope_idx`
ON `workspace_memory_recall_cache` (`workspace_id`, `cache_key`);
--> statement-breakpoint
CREATE INDEX `workspace_memory_recall_cache_workspace_stale_idx`
ON `workspace_memory_recall_cache` (`workspace_id`, `stale`, `updated_at`);
--> statement-breakpoint
CREATE TABLE `workspace_memory_capture_outbox` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `binding_id` text,
  `idempotency_key` text NOT NULL,
  `kind` text DEFAULT 'conversation_capture' NOT NULL,
  `payload` text NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `attempts` integer DEFAULT 0 NOT NULL,
  `max_attempts` integer DEFAULT 8 NOT NULL,
  `next_attempt_at` integer,
  `last_error` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `delivered_at` integer,
  `lease_expires_at` integer,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`binding_id`) REFERENCES `workspace_memory_bindings`(`id`) ON UPDATE no action ON DELETE set null,
  CONSTRAINT `workspace_memory_capture_outbox_json_check`
    CHECK (json_valid(`payload`)),
  CONSTRAINT `workspace_memory_capture_outbox_status_check`
    CHECK (`status` IN ('pending', 'in_flight', 'delivered', 'failed', 'dead')),
  CONSTRAINT `workspace_memory_capture_outbox_attempts_check`
    CHECK (`attempts` >= 0 AND `max_attempts` > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_memory_capture_outbox_idempotency_idx`
ON `workspace_memory_capture_outbox` (`workspace_id`, `idempotency_key`);
--> statement-breakpoint
CREATE INDEX `workspace_memory_capture_outbox_fifo_idx`
ON `workspace_memory_capture_outbox` (`status`, `next_attempt_at`, `created_at`);
--> statement-breakpoint
CREATE TABLE `workspace_memory_sync_audit` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `action` text NOT NULL,
  `status` text NOT NULL,
  `detail` text DEFAULT '{}' NOT NULL,
  `binding_id` text,
  `outbox_id` text,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`workspace_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT `workspace_memory_sync_audit_json_check`
    CHECK (json_valid(`detail`))
);
--> statement-breakpoint
CREATE INDEX `workspace_memory_sync_audit_workspace_idx`
ON `workspace_memory_sync_audit` (`workspace_id`, `created_at`);
