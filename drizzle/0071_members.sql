CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`member_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`device_limit` integer DEFAULT 2 NOT NULL,
	`created_by` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`used_at` integer,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invites_code_hash_idx` ON `invites` (`code_hash`);--> statement-breakpoint
CREATE INDEX `invites_member_idx` ON `invites` (`member_id`);--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`kind` text DEFAULT 'staff' NOT NULL,
	`avatar` text,
	`terminal_enabled` integer DEFAULT 0 NOT NULL,
	`permissions` text,
	`name_source` text DEFAULT 'user' NOT NULL,
	`tour_done_at` integer,
	`created_at` integer NOT NULL,
	`created_by` text,
	`disabled_at` integer
);
--> statement-breakpoint
CREATE INDEX `members_status_idx` ON `members` (`status`);--> statement-breakpoint
ALTER TABLE `api_devices` ADD `member_id` text;--> statement-breakpoint
CREATE INDEX `api_devices_member_idx` ON `api_devices` (`member_id`);--> statement-breakpoint
ALTER TABLE `board_members` ADD `member_id` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `access` text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE `telegram_users` ADD `member_id` text;
--> statement-breakpoint
-- ---- Data migration: «without a change in behaviour» (design §9). Forward-only; take a backup copy before it. ----
-- 1. The owner member. Name: people card «me» (relationship = self), else the label of the first owner device, else
--    empty. profile.json is not readable from SQL: at start-up `reconcileOwnerName` replaces a name whose source is
--    `migration` with the profile name (design order: profile.json, the «me» card, the device label).
INSERT INTO `members` (`id`, `name`, `role`, `status`, `kind`, `terminal_enabled`, `name_source`, `created_at`)
SELECT lower(hex(randomblob(16))),
  COALESCE(
    (SELECT trim(`name`) FROM `people` WHERE `relationship` = 'self' AND trim(`name`) <> '' ORDER BY `created_at` LIMIT 1),
    (SELECT trim(`label`) FROM `api_devices` WHERE `role` = 'owner' AND `revoked_at` IS NULL AND trim(`label`) <> '' ORDER BY `created_at` LIMIT 1),
    ''),
  'owner', 'active', 'staff', 1, 'migration', CAST(strftime('%s', 'now') AS integer) * 1000
WHERE NOT EXISTS (SELECT 1 FROM `members` WHERE `role` = 'owner');--> statement-breakpoint
-- 2. Every existing device belongs to the owner. Its current role stays in `api_devices.role` and now reads as the
--    device's restriction: a view-only phone stays view-only, an owner device is unrestricted.
UPDATE `api_devices` SET `member_id` = (SELECT `id` FROM `members` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `member_id` IS NULL;--> statement-breakpoint
-- 3. Every project is «only me» (`projects.access` defaults to 'owner'); private projects keep their separate flag.
UPDATE `projects` SET `access` = 'owner' WHERE `access` IS NULL OR `access` NOT IN ('owner', 'all');--> statement-breakpoint
-- 4. Telegram: the owner's account joins the owner; everyone else becomes a member with the access they have today
--    (Telegram's own role keeps deciding what the bot lets them do until the bot reads member rights).
UPDATE `telegram_users` SET `member_id` = (SELECT `id` FROM `members` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `role` = 'owner' AND `member_id` IS NULL;--> statement-breakpoint
INSERT INTO `members` (`id`, `name`, `role`, `status`, `kind`, `terminal_enabled`, `name_source`, `created_at`, `disabled_at`)
SELECT 'tg_' || `user_id`,
  COALESCE(NULLIF(trim(`display_name`), ''), NULLIF(trim(`username`), ''), 'Telegram ' || `user_id`),
  CASE `role` WHEN 'viewer' THEN 'observer' ELSE 'member' END,
  CASE WHEN `revoked_at` IS NULL THEN 'active' ELSE 'disabled' END,
  'staff', 0, 'migration', `paired_at`, `revoked_at`
FROM `telegram_users` WHERE `role` <> 'owner' AND `member_id` IS NULL
  AND NOT EXISTS (SELECT 1 FROM `members` WHERE `id` = 'tg_' || `telegram_users`.`user_id`);--> statement-breakpoint
UPDATE `telegram_users` SET `member_id` = 'tg_' || `user_id` WHERE `role` <> 'owner' AND `member_id` IS NULL;--> statement-breakpoint
-- 5. «Me» on boards is the owner.
UPDATE `board_members` SET `member_id` = (SELECT `id` FROM `members` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `is_me` = 1 AND `member_id` IS NULL;
