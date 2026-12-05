CREATE TABLE `studio_generations` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`model_label` text NOT NULL,
	`prompt` text NOT NULL,
	`params_json` text NOT NULL,
	`input_asset_ids_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`error_json` text,
	`progress` real,
	`outputs_json` text DEFAULT '[]' NOT NULL,
	`cost_usd` real,
	`cost_estimated` integer DEFAULT false NOT NULL,
	`external_ref_json` text,
	`favorite` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `studio_generations_created_idx` ON `studio_generations` (`created_at`);