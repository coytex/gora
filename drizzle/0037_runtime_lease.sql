CREATE TABLE runtime_lease (
	`id` integer PRIMARY KEY CHECK (`id` = 1),
	`owner_instance_id` text NOT NULL,
	`owner_kind` text NOT NULL,
	`hostname` text NOT NULL,
	`pid` integer NOT NULL,
	`epoch` integer NOT NULL,
	`acquired_at` integer NOT NULL,
	`heartbeat_at` integer NOT NULL
);
