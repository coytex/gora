CREATE TABLE `agent_execution_preferences` (
	`id` text PRIMARY KEY NOT NULL CHECK (`id` = 'subagent-default'),
	`provider_id` text NOT NULL,
	`model_id` text,
	`revision` integer NOT NULL CHECK (`revision` > 0),
	`updated_at` integer NOT NULL
);
