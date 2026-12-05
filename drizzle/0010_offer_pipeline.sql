CREATE TABLE `offer_pipeline_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`offer_id` text NOT NULL,
	`version_id` text,
	`chat_id` text,
	`sub_chat_id` text,
	`provider` text DEFAULT 'claude-code' NOT NULL,
	`model` text,
	`status` text DEFAULT 'ANALYZING' NOT NULL,
	`stage` text DEFAULT 'ANALYSIS' NOT NULL,
	`current_step_id` text,
	`progress` integer DEFAULT 0 NOT NULL,
	`workspace_path` text,
	`version_path` text,
	`manifest_path` text,
	`last_error` text,
	`finished_at` integer,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_runs_offer_id_idx` ON `offer_pipeline_runs` (`offer_id`);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_runs_status_idx` ON `offer_pipeline_runs` (`status`);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_runs_sub_chat_id_idx` ON `offer_pipeline_runs` (`sub_chat_id`);
--> statement-breakpoint
CREATE TABLE `offer_pipeline_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`kind` text NOT NULL,
	`stage` text NOT NULL,
	`key` text NOT NULL,
	`route` text,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`available_at` integer,
	`prompt` text,
	`input` text DEFAULT '{}' NOT NULL,
	`output` text DEFAULT '{}' NOT NULL,
	`artifacts` text DEFAULT '[]' NOT NULL,
	`checkpoint_commit` text,
	`error` text,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `offer_pipeline_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_steps_run_id_idx` ON `offer_pipeline_steps` (`run_id`);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_steps_status_idx` ON `offer_pipeline_steps` (`status`);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_steps_run_sequence_idx` ON `offer_pipeline_steps` (`run_id`,`sequence`);
--> statement-breakpoint
CREATE TABLE `offer_pipeline_events` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`step_id` text,
	`level` text DEFAULT 'info' NOT NULL,
	`type` text NOT NULL,
	`message` text NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `offer_pipeline_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_events_run_id_idx` ON `offer_pipeline_events` (`run_id`);
--> statement-breakpoint
CREATE INDEX `offer_pipeline_events_created_at_idx` ON `offer_pipeline_events` (`created_at`);
