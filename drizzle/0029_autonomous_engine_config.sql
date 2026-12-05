ALTER TABLE `autonomous_tasks`
ADD `engine_config` text DEFAULT '{}' NOT NULL
CHECK (json_valid(`engine_config`));
