CREATE TABLE `telegram_messages` (
	`chat_id` text NOT NULL,
	`message_id` integer NOT NULL,
	`chat_key` text NOT NULL,
	`ts` integer NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`text` text NOT NULL,
	`reply_to_id` integer,
	`reply_name` text,
	PRIMARY KEY(`chat_id`, `message_id`)
);
--> statement-breakpoint
CREATE INDEX `telegram_messages_chat_ts_idx` ON `telegram_messages` (`chat_key`,`ts`);
