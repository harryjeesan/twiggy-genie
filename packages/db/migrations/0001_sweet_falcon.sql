ALTER TABLE "chat_sessions" ADD COLUMN "state" jsonb;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;