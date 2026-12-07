"use client";

import type {
  OnlineExamResultsResponse,
  Scoring,
} from "@medaris/services/tedrisat";
import { AlertDialog } from "@medaris/ui/mds/alert-dialog";
import { Button } from "@medaris/ui/mds/button";
import { RadioGroup } from "@medaris/ui/mds/radio-group";
import { useToaster } from "@medaris/ui/mds/toast";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { handleUnauthenticated } from "~/lib/unauthenticated";
import { readExamResults, rescoreExam } from "../results-actions";

type Results = OnlineExamResultsResponse;

/** The questions with two correct options or more, the ones a rescore changes. */
export const multiCorrectCount = (results: Results): number =>
  results.questions.filter(
    (q) => q.options.filter((o) => o.correct).length >= 2
  ).length;

/**
 * "Çok doğrulu sorular" on an online exam's results (MDRS-248; the medrese,
 * 7 Dec 2026: "Çoktan seçmeli sorularda hocamızın dediği seçeneği uygulamamız
 * gerekiyor tüm çoklu cevaplara"): once the exam has ended for everyone, the
 * team picks one scoring for every question with two correct options or
 * more, and tedrisat scores everyone who finished again. The page reads the
 * results again after it.
 */
export function RescoreSection({
  results,
  onRescored,
}: {
  results: Results;
  onRescored: (fresh: Results) => void;
}) {
  const t = useTranslations("nazar");
  const { notify } = useToaster();
  const [scoring, setScoring] = useState<Scoring>(
    // The medrese's pick (7 Dec 2026): a share for each right mark.
    "IN_SHARES"
  );
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = multiCorrectCount(results);

  const scoringLabel = (value: Scoring) =>
    value === "ALL_OR_NOTHING"
      ? t("OnlineExams.scoringAll")
      : value === "ANY_CORRECT"
        ? t("OnlineExams.scoringAny")
        : t("OnlineExams.scoringShares");

  const rescore = async () => {
    setAsking(false);
    setBusy(true);
    try {
      const result = await rescoreExam(results.exam.id, scoring);
      if (handleUnauthenticated(result)) return;
      if (!("success" in result) || !result.success) {
        const code = "code" in result ? String(result.code) : null;
        notify({
          tone: "error",
          title: t("ExamResults.rescoreFailed"),
          description:
            code === "EXAM_STILL_OPEN"
              ? t("ExamResults.rescoreStillOpen")
              : code === "AUTHZ_FORBIDDEN"
                ? t("Problems.actionForbidden")
                : t("Problems.actionGeneric"),
        });
        return;
      }
      notify({
        tone: "success",
        title: t("ExamResults.rescoredToast", {
          questions: result.data.questions,
          rescored: result.data.rescored,
        }),
      });
      const fresh = await readExamResults(results.exam.id);
      if ("success" in fresh && fresh.success) onRescored(fresh.data);
    } catch {
      notify({
        tone: "error",
        title: t("ExamResults.rescoreFailed"),
        description: t("Problems.actionGeneric"),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="mds-card flex flex-col gap-3 p-4"
      aria-labelledby="results-rescore"
    >
      <h2 id="results-rescore" className="mds-h2">
        {t("ExamResults.rescoreTitle")}
      </h2>
      {count === 0 ? (
        <p className="mds-body">{t("ExamResults.rescoreNone")}</p>
      ) : !results.exam.mayRescore ? (
        <p className="mds-body">{t("ExamResults.rescoreWaits")}</p>
      ) : (
        <>
          <p className="mds-body">{t("ExamResults.rescoreBody", { count })}</p>
          <RadioGroup
            legend={t("OnlineExams.scoringLegend")}
            value={scoring}
            onChange={(value) => setScoring(value as Scoring)}
            options={[
              {
                value: "IN_SHARES",
                label: t("OnlineExams.scoringShares"),
                description: t("OnlineExams.scoringSharesHelp"),
              },
              {
                value: "ALL_OR_NOTHING",
                label: t("OnlineExams.scoringAll"),
                description: t("OnlineExams.scoringAllHelp"),
              },
              {
                value: "ANY_CORRECT",
                label: t("OnlineExams.scoringAny"),
                description: t("OnlineExams.scoringAnyHelp"),
              },
            ]}
          />
          <div>
            <Button onClick={() => setAsking(true)} disabled={busy}>
              {t("ExamResults.rescoreAction")}
            </Button>
          </div>
        </>
      )}
      <AlertDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("ExamResults.rescoreConfirmTitle")}
        confirmLabel={t("ExamResults.rescoreConfirm")}
        cancelLabel={t("ExamResults.cancel")}
        closeLabel={t("Shell.close")}
        onConfirm={rescore}
      >
        {t("ExamResults.rescoreConfirmBody", {
          count,
          scoring: scoringLabel(scoring),
        })}
      </AlertDialog>
    </section>
  );
}
