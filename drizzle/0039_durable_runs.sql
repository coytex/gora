CREATE TABLE runs (
	`id` text PRIMARY KEY NOT NULL,
	`client_message_id` text NOT NULL,
	`request_hash` text NOT NULL,
	`sub_chat_id` text NOT NULL REFERENCES sub_chats(`id`) ON DELETE CASCADE,
	`chat_id` text NOT NULL,
	`target` text NOT NULL,
	`provider` text NOT NULL,
	`status` text NOT NULL,
	`owner_epoch` integer NOT NULL,
	`last_seq` integer NOT NULL DEFAULT 0,
	`provider_session_id` text,
	`error_text` text,
	`uncertainty` text,
	`input_json` text NOT NULL,
	`accepted_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX runs_sub_chat_client_msg_uq ON runs (`sub_chat_id`,`client_message_id`);
--> statement-breakpoint
CREATE INDEX runs_sub_chat_created_idx ON runs (`sub_chat_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX runs_status_idx ON runs (`status`);
--> statement-breakpoint
CREATE TABLE run_events (
	`run_id` text NOT NULL REFERENCES runs(`id`) ON DELETE CASCADE,
	`seq` integer NOT NULL,
	`type` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`run_id`, `seq`)
);
