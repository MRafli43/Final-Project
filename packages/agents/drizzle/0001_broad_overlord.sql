CREATE TABLE `memory_messages` (
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`position` integer NOT NULL,
	`run_id` text NOT NULL,
	`turn` integer NOT NULL,
	`message` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `session_id`, `position`),
	FOREIGN KEY (`user_id`,`session_id`) REFERENCES `memory_sessions`(`user_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `memory_sessions` (
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`version` text NOT NULL,
	`next_position` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `session_id`)
);
--> statement-breakpoint
CREATE TABLE `memory_writes` (
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`key` text NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`user_id`, `session_id`, `key`),
	FOREIGN KEY (`user_id`,`session_id`) REFERENCES `memory_sessions`(`user_id`,`session_id`) ON UPDATE no action ON DELETE cascade
);
