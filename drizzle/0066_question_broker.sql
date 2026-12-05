CREATE TABLE `orchestrator_inbox` (
	`id` text PRIMARY KEY NOT NULL,
	`orchestrator_chat_id` text NOT NULL,
	`kind` text NOT NULL,
	`task_id` text,
	`question_id` text,
	`text` text NOT NULL,
	`decision` integer DEFAULT 1 NOT NULL,
	`dedupe_key` text,
	`created_at` integer NOT NULL,
	`delivered_at` integer,
	FOREIGN KEY (`orchestrator_chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `orchestrator_inbox_pending_idx` ON `orchestrator_inbox` (`orchestrator_chat_id`,`delivered_at`);--> statement-breakpoint
CREATE TABLE `task_pending_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`delivery` text NOT NULL,
	`text` text NOT NULL,
	`origin_json` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `project_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_pending_messages_task_idx` ON `task_pending_messages` (`task_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `task_questions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text NOT NULL,
	`orchestrator_chat_id` text NOT NULL,
	`sub_chat_id` text,
	`run_id` text,
	`root_run_id` text,
	`tool_use_id` text,
	`source` text NOT NULL,
	`questions_json` text DEFAULT '[]' NOT NULL,
	`risk` text DEFAULT 'normal' NOT NULL,
	`risk_reasons` text,
	`default_answer` text,
	`state` text DEFAULT 'open' NOT NULL,
	`routed_to` text DEFAULT 'main' NOT NULL,
	`answer_json` text,
	`answered_by` text,
	`rationale` text,
	`owner_question_json` text,
	`created_at` integer NOT NULL,
	`main_deadline_at` integer,
	`escalated_at` integer,
	`answered_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `project_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`orchestrator_chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "task_questions_state_check" CHECK("task_questions"."state" IN ('open', 'answered', 'escalated', 'cancelled', 'orphaned'))
);
--> statement-breakpoint
CREATE INDEX `task_questions_orchestrator_state_idx` ON `task_questions` (`orchestrator_chat_id`,`state`);--> statement-breakpoint
CREATE INDEX `task_questions_task_idx` ON `task_questions` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_questions_tool_use_idx` ON `task_questions` (`tool_use_id`);