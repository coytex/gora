CREATE TABLE `project_access_grants` (
	`private_project_id` text NOT NULL,
	`granted_project_id` text NOT NULL,
	`created_at` integer,
	PRIMARY KEY(`private_project_id`, `granted_project_id`),
	FOREIGN KEY (`private_project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`granted_project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `api_agent_tokens` ADD `project_id` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `visibility` text DEFAULT 'normal' NOT NULL;