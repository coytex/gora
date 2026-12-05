ALTER TABLE `chats` ADD `kind` text DEFAULT 'workspace' NOT NULL;--> statement-breakpoint
CREATE INDEX `chats_kind_idx` ON `chats` (`kind`);--> statement-breakpoint
-- Promote legacy Hub rows (created as name "Main" before kind existed)
UPDATE `chats` SET `kind` = 'hub' WHERE `name` = 'Main';
