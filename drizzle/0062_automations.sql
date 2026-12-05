CREATE TABLE `automation_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`automation_id` text NOT NULL,
	`reason` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`chat_id` text,
	`sub_chat_id` text,
	`project_id` text,
	`run_id` text,
	`provider` text,
	`model` text,
	`result` text,
	`notify_desktop` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`automation_id`) REFERENCES `automations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `automation_runs_automation_idx` ON `automation_runs` (`automation_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `automation_runs_status_idx` ON `automation_runs` (`status`);--> statement-breakpoint
CREATE TABLE `automations` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`prompt` text NOT NULL,
	`target_kind` text DEFAULT 'hub' NOT NULL,
	`project_id` text,
	`chat_mode` text DEFAULT 'new' NOT NULL,
	`chat_id` text,
	`provider` text,
	`model` text,
	`effort` text,
	`trigger_kind` text NOT NULL,
	`trigger` text NOT NULL,
	`trigger_state` text,
	`time_zone` text DEFAULT 'UTC' NOT NULL,
	`notify_desktop` integer DEFAULT true NOT NULL,
	`notify_mobile` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`next_run_at` integer,
	`last_run_at` integer,
	`last_status` text,
	`webhook_token_hash` text,
	`webhook_token_hint` text,
	`protected_ok` integer DEFAULT false NOT NULL,
	`max_runs_per_day` integer DEFAULT 24 NOT NULL,
	`paused_reason` text,
	`template_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `automations_due_idx` ON `automations` (`status`,`next_run_at`);--> statement-breakpoint
CREATE INDEX `automations_project_idx` ON `automations` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `automations_webhook_idx` ON `automations` (`webhook_token_hash`);