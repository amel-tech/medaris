-- Reverses migrations/0086_exam_several_correct_setting.sql. The app never
-- runs this: drizzle's migrator only moves forward. To roll back by hand, run
-- these statements in one transaction, then delete 0086's row from
-- "drizzle"."__drizzle_migrations" so that the next boot applies it again.
--
-- A question with no setting of its own takes the one it is given now: its
-- exam's for two correct options or more, radio buttons otherwise. Lost: the
-- exam-wide setting itself, and which questions followed it.
UPDATE "exam_questions" q
SET "answer_mode" = coalesce(e."several_correct_answer_mode", 'SINGLE'),
    "scoring" = e."several_correct_scoring"
FROM "online_exams" e
WHERE e."id" = q."exam_id"
  AND q."answer_mode" IS NULL
  AND (SELECT count(*) FROM "exam_options" o
       WHERE o."question_id" = q."id" AND o."correct") >= 2;
UPDATE "exam_questions" SET "answer_mode" = 'SINGLE', "scoring" = NULL
WHERE "answer_mode" IS NULL;
ALTER TABLE "online_exams" DROP CONSTRAINT "online_exams_several_correct_check";
ALTER TABLE "online_exams" DROP COLUMN "several_correct_scoring";
ALTER TABLE "online_exams" DROP COLUMN "several_correct_answer_mode";
ALTER TABLE "exam_questions" DROP CONSTRAINT "exam_questions_scoring_check";
ALTER TABLE "exam_questions" ALTER COLUMN "answer_mode" SET DEFAULT 'SINGLE';
ALTER TABLE "exam_questions" ALTER COLUMN "answer_mode" SET NOT NULL;
ALTER TABLE "exam_questions" ADD CONSTRAINT "exam_questions_scoring_check" CHECK (("exam_questions"."answer_mode" = 'MULTIPLE') = ("exam_questions"."scoring" is not null));
