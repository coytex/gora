ALTER TABLE `finance_accounts` ADD `sort_order` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `finance_accounts` ADD `archived_at` integer;
--> statement-breakpoint
ALTER TABLE `finance_accounts` ADD `deleted_at` integer;
--> statement-breakpoint
ALTER TABLE `finance_transactions` ADD `deleted_at` integer;
--> statement-breakpoint
ALTER TABLE `habits` ADD `sort_order` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `habits` ADD `archived_at` integer;
