"use client";

import type { ExamKind } from "@medaris/services/tedrisat";
import { AlertDialog } from "@medaris/ui/mds/alert-dialog";
import { Button } from "@medaris/ui/mds/button";
import { Icon } from "@medaris/ui/mds/icon";
import { useToaster } from "@medaris/ui/mds/toast";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import type { Messages } from "~/lib/i18n/messages";
import { handleUnauthenticated } from "~/lib/unauthenticated";
import { deleteOnlineExam } from "../actions";
import { onlineExamErrorKey } from "../online-exams";

/**
 * A refusal of "Seti sil" or "Sınavı sil", in words: one locked (published,
 * or a talebe has a sitting of it), one gone meanwhile, any other. The two
 * namespaces share the key names.
 */
export const deleteErrorKey = (code: string, kind: ExamKind): string =>
  code === "EXAM_LOCKED"
    ? `${namespaceOf(kind)}.deleteLocked`
    : code === "EXAM_NOT_FOUND"
      ? `${namespaceOf(kind)}.deleteGone`
      : onlineExamErrorKey(code);

const namespaceOf = (kind: ExamKind) =>
  kind === "PRACTICE" ? "Practice" : "OnlineExams";

/**
 * "Sil" of a çalışma seti (MDRS-248), in a row of "Çalışma Soruları" or as
 * "Seti sil" on the set's page; and "Sınavı sil" (MDRS-248) at the end of a
 * draft exam's page. It asks first, naming the exam and that its questions
 * go with it; then it is deleted, a short note says so and the list is drawn
 * again (`row`) or opened (`page`). A set a talebe has started, or an exam a
 * talebe has a sitting of it, is locked: the button stays, off, with the reason
 * written beside it, since the API refuses it (EXAM_LOCKED).
 */
export function DeleteOnlineExam({
  kind = "PRACTICE",
  courseId,
  examId,
  title,
  locked,
  placement,
}: {
  kind?: ExamKind;
  courseId: string;
  examId: string;
  title: string;
  locked: boolean;
  placement: "row" | "page";
}) {
  const t = useTranslations("nazar");
  const words = t as unknown as Messages;
  const router = useRouter();
  const { notify } = useToaster();
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const reasonId = `delete-reason-${useId().replace(/[^\w-]/g, "")}`;
  const practice = kind === "PRACTICE";
  const ns = namespaceOf(kind);
  const listHref = practice
    ? `/ders/${courseId}/calisma-sorulari`
    : `/ders/${courseId}/sinavlar`;

  const remove = async () => {
    setAsking(false);
    setSending(true);
    try {
      const result = await deleteOnlineExam(examId);
      if (handleUnauthenticated(result)) return;
      if (!result.success) {
        notify({
          id: "online-exam-delete",
          tone: "error",
          title: t(`${ns}.deleteFailed`),
          description: words(deleteErrorKey(result.code, kind)),
        });
        // Locked or gone meanwhile: the page shows it as it now stands.
        if (result.code === "EXAM_LOCKED" || result.code === "EXAM_NOT_FOUND")
          router.refresh();
        return;
      }
      notify({
        id: "online-exam-delete",
        tone: "success",
        title: t(`${ns}.deleted`, { title }),
      });
      if (placement === "page") {
        router.push(listHref);
      } else {
        router.refresh();
      }
    } catch {
      notify({
        id: "online-exam-delete",
        tone: "error",
        title: t(`${ns}.deleteFailed`),
      });
    } finally {
      setSending(false);
    }
  };

  const row = placement === "row";
  const button = (
    <Button
      variant={row ? "outline" : "destructive"}
      size={row ? "small" : "regular"}
      iconLeft={<Icon name="trash" size="sm" />}
      disabled={locked}
      loading={sending}
      aria-label={row ? t("Practice.deleteLabel", { title }) : undefined}
      aria-describedby={locked ? reasonId : undefined}
      onClick={() => setAsking(true)}
    >
      {row ? t("Practice.delete") : t(`${ns}.deleteSet`)}
    </Button>
  );
  const reason = locked ? (
    <span id={reasonId} className="mds-body-sm text-neutral-muted">
      {row
        ? t("Practice.deleteLockedShort")
        : practice
          ? t("Practice.deleteLocked")
          : t("OnlineExams.deleteLockedReason")}
    </span>
  ) : null;
  const dialog = (
    <AlertDialog
      open={asking}
      onOpenChange={setAsking}
      title={t(`${ns}.deleteTitle`, { title })}
      confirmLabel={t(`${ns}.deleteSet`)}
      cancelLabel={t("OnlineExams.cancel")}
      closeLabel={t("Shell.close")}
      confirmVariant="destructive"
      onConfirm={remove}
    >
      {t(`${ns}.deleteBody`)}
    </AlertDialog>
  );

  if (row) {
    return (
      <span className="inline-flex flex-wrap items-center justify-end gap-2">
        {reason}
        {button}
        {dialog}
      </span>
    );
  }
  return (
    <section
      className="mds-card flex flex-col gap-3 p-4"
      aria-labelledby="delete-set-title"
    >
      <h2 id="delete-set-title" className="mds-h2">
        {t(`${ns}.deleteSet`)}
      </h2>
      <p className="mds-body-sm text-neutral-muted">
        {locked ? reason : t(`${ns}.deleteHelp`)}
      </p>
      <div>{button}</div>
      {dialog}
    </section>
  );
}
