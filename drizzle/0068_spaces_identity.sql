ALTER TABLE `content_spaces` ADD `icon` text;--> statement-breakpoint
ALTER TABLE `content_spaces` ADD `color` text;--> statement-breakpoint
ALTER TABLE `content_spaces` ADD `position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `content_spaces` ADD `default_agent_id` text;--> statement-breakpoint
ALTER TABLE `content_spaces` ADD `default_provider` text;--> statement-breakpoint
ALTER TABLE `content_spaces` ADD `default_model` text;