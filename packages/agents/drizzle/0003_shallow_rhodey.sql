CREATE TABLE `job_extraction_attempts` (
	`job_id` text PRIMARY KEY NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL,
	`last_outcome` text NOT NULL,
	`last_attempt_at` text NOT NULL,
	`next_attempt_at` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "job_extraction_attempts_outcome_check" CHECK("job_extraction_attempts"."last_outcome" in ('empty', 'failed')),
	CONSTRAINT "job_extraction_attempts_attempts_check" CHECK("job_extraction_attempts"."attempts" > 0)
);
