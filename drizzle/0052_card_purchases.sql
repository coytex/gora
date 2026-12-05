ALTER TABLE `finance_transactions` ADD `liability_id` text REFERENCES finance_liabilities(id) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `finance_transactions_liability_idx` ON `finance_transactions` (`liability_id`,`date`);
