ALTER TABLE `chats` ADD `parent_chat_id` text REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
CREATE INDEX `chats_parent_chat_id_idx` ON `chats` (`parent_chat_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `chats_one_active_project_chat_idx` ON `chats` (`project_id`) WHERE "chats"."kind" = 'project' AND "chats"."archived_at" IS NULL;--> statement-breakpoint
ALTER TABLE `sub_chats` ADD `provider` text;--> statement-breakpoint
ALTER TABLE `sub_chats` ADD `model` text;--> statement-breakpoint
CREATE TABLE `project_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`orchestrator_chat_id` text NOT NULL,
	`task_chat_id` text NOT NULL,
	`task_sub_chat_id` text,
	`title` text NOT NULL,
	`brief` text DEFAULT '{}' NOT NULL,
	`scope_paths` text DEFAULT '[]' NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`mode` text DEFAULT 'agent' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`report` text,
	`last_error` text,
	`created_by_sub_chat_id` text,
	`idempotency_key` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`last_activity_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`orchestrator_chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_sub_chat_id`) REFERENCES `sub_chats`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "project_tasks_status_check" CHECK("project_tasks"."status" IN ('queued', 'running', 'needs_input', 'stalled', 'done', 'failed', 'cancelled')),
	CONSTRAINT "project_tasks_mode_check" CHECK("project_tasks"."mode" IN ('plan', 'agent')),
	CONSTRAINT "project_tasks_brief_json_check" CHECK(json_valid("project_tasks"."brief")),
	CONSTRAINT "project_tasks_scope_json_check" CHECK(json_valid("project_tasks"."scope_paths")),
	CONSTRAINT "project_tasks_report_json_check" CHECK("project_tasks"."report" IS NULL OR json_valid("project_tasks"."report"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_tasks_idempotency_idx` ON `project_tasks` (`orchestrator_chat_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_tasks_task_chat_idx` ON `project_tasks` (`task_chat_id`);--> statement-breakpoint
CREATE INDEX `project_tasks_orchestrator_status_idx` ON `project_tasks` (`orchestrator_chat_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE TABLE `agent_providers` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`command` text NOT NULL,
	`args` text DEFAULT '[]' NOT NULL,
	`env_encrypted` text,
	`env_keys` text DEFAULT '[]' NOT NULL,
	`model` text,
	`template` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "agent_providers_args_json_check" CHECK(json_valid("agent_providers"."args")),
	CONSTRAINT "agent_providers_env_keys_json_check" CHECK(json_valid("agent_providers"."env_keys"))
);
