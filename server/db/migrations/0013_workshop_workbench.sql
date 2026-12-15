ALTER TABLE "workshop_runs" DROP CONSTRAINT "workshop_runs_status_check";--> statement-breakpoint
ALTER TABLE "workshop_runs" ALTER COLUMN "start_stage" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "workshop_runs" ALTER COLUMN "stage_config" SET DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "workshop_runs" ALTER COLUMN "status" SET DEFAULT 'idle';--> statement-breakpoint
ALTER TABLE "workshop_runs" ADD COLUMN "stage_state" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workshop_runs" ADD CONSTRAINT "workshop_runs_status_check" CHECK ("workshop_runs"."status" IN ('idle', 'running', 'done', 'error'));