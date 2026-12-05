CREATE TABLE IF NOT EXISTS `finance_liabilities` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`currency` text DEFAULT 'RUB' NOT NULL,
	`direction` text,
	`person_id` text,
	`counterparty` text,
	`note` text,
	`amount` integer,
	`opening_balance` integer DEFAULT 0 NOT NULL,
	`opening_date` text NOT NULL,
	`due_date` text,
	`credit_limit` integer,
	`grace_days` integer,
	`statement_day` integer,
	`payment_due_day` integer,
	`min_payment_percent` real,
	`annual_rate` real,
	`term_months` integer,
	`start_date` text,
	`payment_type` text,
	`monthly_payment` integer,
	`remind_days` text DEFAULT '[3,1]' NOT NULL,
	`remind_time` text DEFAULT '10:00' NOT NULL,
	`time_zone` text,
	`closed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `finance_liabilities_kind_idx` ON `finance_liabilities` (`kind`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `finance_liability_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`liability_id` text NOT NULL,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`note` text,
	`transaction_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`liability_id`) REFERENCES `finance_liabilities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `finance_transactions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `finance_liability_payments_liability_idx` ON `finance_liability_payments` (`liability_id`,`date`);
--> statement-breakpoint
ALTER TABLE `reminders` ADD `liability_id` text;
