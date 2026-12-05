ALTER TABLE `notes` ADD `is_pinned` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `notes` ADD `mood` integer;--> statement-breakpoint
ALTER TABLE `notes` ADD `mood_energy` integer;--> statement-breakpoint
ALTER TABLE `notes` ADD `mood_stress` integer;--> statement-breakpoint
ALTER TABLE `notes` ADD `note_date` text;--> statement-breakpoint
CREATE INDEX `notes_note_date_idx` ON `notes` (`note_date`);--> statement-breakpoint
INSERT INTO `note_folders` (`id`, `name`, `parent_id`, `position`, `created_at`, `updated_at`)
SELECT lower(hex(randomblob(12))), 'Journal', NULL, -1, (CAST(strftime('%s','now') AS integer) * 1000), (CAST(strftime('%s','now') AS integer) * 1000)
WHERE NOT EXISTS (
  SELECT 1 FROM `note_folders` WHERE `name` = 'Journal' AND (`parent_id` IS NULL OR `parent_id` = '')
);--> statement-breakpoint
INSERT INTO `notes` (
  `id`, `title`, `content`, `content_html`, `category`, `tags`, `is_important`,
  `folder_id`, `deleted_at`, `created_at`, `updated_at`,
  `mood`, `mood_energy`, `mood_stress`, `is_pinned`, `note_date`
)
SELECT
  d.`id`,
  d.`title`,
  d.`content`,
  d.`content_html`,
  'journal',
  '["journal"]',
  COALESCE(d.`is_favorite`, 0),
  (SELECT `id` FROM `note_folders` WHERE `name` = 'Journal' AND (`parent_id` IS NULL OR `parent_id` = '') LIMIT 1),
  NULL,
  d.`created_at`,
  d.`updated_at`,
  d.`mood`,
  d.`mood_energy`,
  d.`mood_stress`,
  COALESCE(d.`is_pinned`, 0),
  CASE
    WHEN typeof(d.`created_at`) = 'integer'
      THEN strftime('%Y-%m-%d', d.`created_at` / 1000, 'unixepoch', 'localtime')
    ELSE strftime('%Y-%m-%d', 'now', 'localtime')
  END
FROM `diary_entries` d
WHERE NOT EXISTS (SELECT 1 FROM `notes` n WHERE n.`id` = d.`id`);
