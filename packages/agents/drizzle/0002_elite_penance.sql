CREATE TABLE `job_requirements` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`text` text NOT NULL,
	`importance` text NOT NULL,
	`source_quote` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "job_requirements_importance_check" CHECK("job_requirements"."importance" in ('required', 'optional'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_requirements_job_id_text_unique` ON `job_requirements` (`job_id`,`text`);