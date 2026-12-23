ALTER TABLE "exam_questions" DROP CONSTRAINT "exam_questions_scoring_check";--> statement-breakpoint
ALTER TABLE "exam_questions" ALTER COLUMN "answer_mode" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "exam_questions" ALTER COLUMN "answer_mode" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "online_exams" ADD COLUMN "several_correct_answer_mode" "exam_answer_mode";--> statement-breakpoint
ALTER TABLE "online_exams" ADD COLUMN "several_correct_scoring" "exam_scoring";--> statement-breakpoint
ALTER TABLE "exam_questions" ADD CONSTRAINT "exam_questions_scoring_check" CHECK (coalesce("exam_questions"."answer_mode" = 'MULTIPLE', false) = ("exam_questions"."scoring" is not null));--> statement-breakpoint
ALTER TABLE "online_exams" ADD CONSTRAINT "online_exams_several_correct_check" CHECK (coalesce("online_exams"."several_correct_answer_mode" = 'MULTIPLE', false) = ("online_exams"."several_correct_scoring" is not null));--> statement-breakpoint
-- A question with fewer than two correct options was never asked how it is answered: its SINGLE was the column's default, not the hoca's choice (d-1207-76). It is no setting of its own; it stays radio buttons.
UPDATE "exam_questions" SET "answer_mode" = NULL WHERE "answer_mode" = 'SINGLE' AND (SELECT count(*) FROM "exam_options" o WHERE o."question_id" = "exam_questions"."id" AND o."correct") < 2;
