"use client";

import { Alert } from "@medaris/ui/mds/alert";
import { Badge } from "@medaris/ui/mds/badge";
import { Button } from "@medaris/ui/mds/button";
import { PlatformChip } from "@medaris/ui/mds/platform-chip";
import { Table, type TableColumn } from "@medaris/ui/mds/table";
import { useToaster } from "@medaris/ui/mds/toast";
import {
  DEFAULT_TIME_ZONE,
  showsDifferentTime,
  timeZoneCity,
} from "@medaris/utils";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { dayMonthClock } from "~/lib/dates";
import type { Messages } from "~/lib/i18n/messages";
import { handleUnauthenticated } from "~/lib/unauthenticated";
import { whenLabel } from "../../sessions/sessions";
import { addRecording } from "../actions";
import {
  accessOf,
  anyBunnyPending,
  bunnyPending,
  chipOf,
  hostOf,
  recordingErrorKey,
  recordingOpenHref,
  recordingsMoved,
  type SessionSlot,
  slotCounts,
  slotState,
  streamRecordingBody,
  streamToRecord,
  uploadReplaces,
  type WeekBlock,
} from "../recordings";
import { useRefreshWhile } from "../use-refresh-while";
import { type RecordingAbilities, RecordingDialog } from "./recording-dialog";
import { ReleaseDialog } from "./release-dialog";

/**
 * The weeks of Ders kayıtları, newest first, each a table of its sessions and
 * the recording each holds: its title, where it lives (the provider chip, or
 * the host when it has no name), whether it plays yet and who may watch it.
 * Its "Aç" opens a pasted link at its host and a Bunny video on the celse's
 * watch page in Tedris, since Bunny refuses its player opened on its own
 * (`recordingOpenHref`). A
 * session that has none offers "Kayıt ekle", one still ahead too: its
 * recording opens to talebe at its start (26 October); a recording offers
 * "Düzenle" to a holder of `recording.manage` and to a holder of
 * `recording.upload`, whose dialog then holds the upload that replaces the
 * link or the Bunny video, in any status (13 October). A Bunny upload still
 * PROCESSING also offers "Devam et" to a holder of `recording.upload`, for an
 * upload left halfway. All open the one dialog. The clock is read here and
 * moves while the page is open, as on Celseler; while a Bunny upload is being
 * prepared the page is read again every few seconds, until none is.
 *
 * A session that is over, had a live stream and holds no recording also
 * offers "Yayını kayıt olarak ekle" (MDRS-283): one click sends the stream's
 * link to the route "Kayıt ekle" uses, for the enrolled, with the title the
 * form would start from. It plays once YouTube has archived the stream, and
 * the row says so.
 *
 * "Erişim" (MDRS-288) says when talebe may watch each session's recording:
 * "Açık", "{when} açılır" or "Hazır olunca açılır", the time on the course's
 * clock, named when the viewer's shows another; never before the session's
 * start (`opensAt`). A holder of
 * `recording.manage` changes it from the row ("Değiştir"), with or without a
 * recording, as in the recording's own dialog.
 */
export function RecordingsTable({
  courseId,
  blocks,
  closed,
  can,
  locale,
  timeZone,
  courseTimeZone,
  tedrisUrl,
}: {
  courseId: string;
  blocks: WeekBlock[];
  /** the course is closed: nothing is opened to everyone */
  closed: boolean;
  can: RecordingAbilities;
  locale: string;
  /** the viewer's zone, which the sessions' times are written in */
  timeZone: string;
  /** the course's zone, which the release times are typed and written in */
  courseTimeZone: string;
  /** Tedris's address, where a Bunny video's "Aç" leads; null when it is not set */
  tedrisUrl: string | null;
}) {
  const t = useTranslations("nazar");
  const words = t as unknown as Messages;
  const router = useRouter();
  const { notify } = useToaster();
  const [, startTransition] = useTransition();
  /** the session whose stream is being added as its recording */
  const [adding, setAdding] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  const [target, setTarget] = useState<{
    slot: SessionSlot;
    resume: boolean;
  } | null>(null);
  /** the session whose release time is being changed on its own */
  const [releasing, setReleasing] = useState<SessionSlot | null>(null);
  const courseZone =
    courseTimeZone === DEFAULT_TIME_ZONE
      ? t("Sessions.zoneIstanbul")
      : timeZoneCity(courseTimeZone);

  const counts = slotCounts(blocks, now);
  const refresh = () => startTransition(() => router.refresh());

  const addStream = async (slot: SessionSlot, streamUrl: string) => {
    setAdding(slot.lessonId);
    const result = await addRecording(
      slot.lessonId,
      streamRecordingBody(slot, streamUrl, t("Recordings.titleSuffix"))
    );
    if (handleUnauthenticated(result)) return;
    setAdding(null);
    if (result.success) {
      notify({
        title: t("Recordings.fromStreamDone"),
        description: t("Recordings.fromStreamDoneBody", {
          session: slot.title,
        }),
      });
      refresh();
      return;
    }
    notify({
      tone: "error",
      title: t("Recordings.failed"),
      description: words(recordingErrorKey(result.code, result.reason)),
    });
    if (recordingsMoved(result.code)) refresh();
  };
  useRefreshWhile(anyBunnyPending(blocks), refresh);
  const dash = <span aria-hidden="true">—</span>;

  const accessCell = (slot: SessionSlot) => {
    const access = accessOf(slot, now);
    return (
      <span className="flex flex-col items-start gap-1">
        {access.kind === "at" ? (
          <>
            <time dateTime={access.at.toISOString()}>
              {t("Recordings.access.at", {
                when: dayMonthClock(access.at, locale, courseTimeZone),
              })}
            </time>
            {showsDifferentTime(access.at, courseTimeZone, timeZone) ? (
              <span className="mds-caption">
                {t("Recordings.access.zone", { zone: courseZone })}
              </span>
            ) : null}
          </>
        ) : access.kind === "open" ? (
          <span>{t("Recordings.access.open")}</span>
        ) : (
          <span className="text-neutral-muted">
            {t("Recordings.access.whenReady")}
          </span>
        )}
        {can.manage ? (
          <button
            type="button"
            className="mds-link mds-caption"
            aria-label={t("Recordings.access.changeLabel", {
              session: slot.title,
            })}
            onClick={() => setReleasing(slot)}
          >
            {t("Recordings.access.change")}
          </button>
        ) : null}
      </span>
    );
  };

  const columns: TableColumn<SessionSlot>[] = [
    {
      key: "session",
      header: t("Recordings.columns.session"),
      rowHeader: true,
      width: "20%",
      render: (slot) => (
        <span className="flex min-inline-0 flex-col gap-1">
          <span className="font-semibold">
            <bdi>{slot.title}</bdi>
          </span>
          {slot.startsAt ? (
            <time className="mds-caption" dateTime={slot.startsAt}>
              {whenLabel(
                new Date(slot.startsAt),
                { locale, timeZone },
                "short"
              )}
            </time>
          ) : null}
        </span>
      ),
    },
    {
      key: "recording",
      header: t("Recordings.columns.recording"),
      width: "26%",
      render: (slot) => {
        const recording = slot.recording;
        if (!recording) {
          const state = slotState(slot, now);
          return (
            <span className="flex flex-col gap-1">
              <span className="text-neutral-muted">
                {state === "notYet"
                  ? t("Recordings.notYet")
                  : t("Recordings.none")}
              </span>
              {can.manage && streamToRecord(slot, now) ? (
                <span className="mds-caption">
                  {t("Recordings.fromStreamNote")}
                </span>
              ) : null}
            </span>
          );
        }
        const chip = chipOf(recording.provider);
        const openHref = recordingOpenHref(
          recording,
          { courseId, lessonId: slot.lessonId },
          tedrisUrl
        );
        return (
          <span className="flex min-inline-0 flex-col gap-1">
            <span className="font-semibold">
              <bdi>{recording.title}</bdi>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              {chip ? (
                <PlatformChip platform={chip} kind="recording" />
              ) : recording.url ? (
                <bdi dir="ltr" className="mds-caption font-mono">
                  {hostOf(recording.url)}
                </bdi>
              ) : null}
              {openHref ? (
                <a
                  className="mds-link"
                  href={openHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t("Recordings.openLabel", {
                    title: recording.title,
                  })}
                >
                  {t("Recordings.open")}
                </a>
              ) : (
                <span className="mds-caption">{t("Recordings.noLink")}</span>
              )}
            </span>
          </span>
        );
      },
    },
    {
      key: "state",
      header: t("Recordings.columns.state"),
      width: "12%",
      render: (slot) =>
        slot.recording ? (
          <Badge
            variant={
              slot.recording.status === "READY" ? "secondary" : "warning"
            }
          >
            {t(
              slot.recording.status === "READY"
                ? "Recordings.state.ready"
                : "Recordings.state.processing"
            )}
          </Badge>
        ) : (
          dash
        ),
    },
    {
      key: "visibility",
      header: t("Recordings.columns.visibility"),
      width: "12%",
      render: (slot) =>
        slot.recording ? (
          <Badge
            variant={
              slot.recording.visibility === "PUBLIC" ? "live" : "outline"
            }
          >
            {t(
              slot.recording.visibility === "PUBLIC"
                ? "Recordings.visibility.public"
                : "Recordings.visibility.enrolled"
            )}
          </Badge>
        ) : (
          dash
        ),
    },
    {
      key: "access",
      header: t("Recordings.columns.access"),
      width: "14%",
      render: accessCell,
    },
    {
      key: "actions",
      header: (
        <span className="mds-visually-hidden">
          {t("Recordings.columns.actions")}
        </span>
      ),
      align: "right",
      width: "16%",
      render: (slot) => {
        const state = slotState(slot, now);
        if (state === "recorded") {
          const resume =
            can.upload && bunnyPending(slot) ? (
              <Button
                variant="outline"
                size="small"
                aria-label={t("Recordings.upload.resumeLabel", {
                  session: slot.title,
                })}
                onClick={() => setTarget({ slot, resume: true })}
              >
                {t("Recordings.upload.resume")}
              </Button>
            ) : null;
          // "Düzenle" also holds the upload that replaces the recording, which is recording.upload's
          const edit =
            can.manage || (can.upload && uploadReplaces(slot.recording)) ? (
              <Button
                variant="outline"
                size="small"
                aria-label={t("Recordings.editLabel", { session: slot.title })}
                onClick={() => setTarget({ slot, resume: false })}
              >
                {t("Recordings.edit")}
              </Button>
            ) : null;
          if (resume && edit) {
            return (
              <span className="flex flex-wrap items-center justify-end gap-2">
                {resume}
                {edit}
              </span>
            );
          }
          return resume ?? edit ?? dash;
        }
        // "missing" or "notYet": a session ahead takes its recording now and opens it at its start
        if (can.manage || can.upload) {
          const add = (
            <Button
              variant="outline"
              size="small"
              aria-label={t("Recordings.addLabel", { session: slot.title })}
              onClick={() => setTarget({ slot, resume: false })}
            >
              {t("Recordings.add")}
            </Button>
          );
          const streamUrl = can.manage ? streamToRecord(slot, now) : null;
          if (!streamUrl) return add;
          return (
            <span className="flex flex-wrap items-center justify-end gap-2">
              <Button
                variant="outline"
                size="small"
                loading={adding === slot.lessonId}
                disabled={adding !== null && adding !== slot.lessonId}
                aria-label={t("Recordings.fromStreamLabel", {
                  session: slot.title,
                })}
                onClick={() => void addStream(slot, streamUrl)}
              >
                {t("Recordings.fromStream")}
              </Button>
              {add}
            </span>
          );
        }
        return dash;
      },
    },
  ];

  return (
    <div className="flex flex-col gap-6" data-testid="recordings">
      {blocks.length === 0 ? (
        <Alert tone="info" title={t("Recordings.emptyTitle")}>
          <p>{t("Recordings.emptyBody")}</p>
        </Alert>
      ) : (
        <>
          <p className="mds-caption" data-testid="recording-counts">
            {t("Recordings.summary", counts)}
          </p>
          {blocks.map((block) => (
            <section
              key={block.weekId}
              className="flex flex-col gap-3"
              aria-labelledby={`week-${block.weekId}`}
            >
              <h2 id={`week-${block.weekId}`} className="mds-h2">
                {block.title
                  ? t("Recordings.weekHeadingTitled", {
                      week: block.weekNumber,
                      title: block.title,
                    })
                  : t("Recordings.weekHeading", { week: block.weekNumber })}
              </h2>
              <Table
                caption={t("Recordings.weekCaption", {
                  week: block.weekNumber,
                })}
                responsive="stack"
                columns={columns}
                rows={block.slots}
                rowKey={(slot) => slot.lessonId}
              />
            </section>
          ))}
        </>
      )}
      {target ? (
        <RecordingDialog
          // a fresh form for every session, every recording it holds, and every way in
          key={`${target.slot.lessonId}-${target.slot.recording?.id ?? "new"}-${target.resume}`}
          slot={target.slot}
          can={can}
          resume={target.resume}
          closed={closed}
          timeZone={courseTimeZone}
          onClose={() => setTarget(null)}
          onDone={refresh}
        />
      ) : null}
      {releasing ? (
        <ReleaseDialog
          key={releasing.lessonId}
          lessonId={releasing.lessonId}
          session={releasing.title}
          held={releasing.availableAt}
          startsAt={releasing.startsAt}
          timeZone={courseTimeZone}
          onClose={() => setReleasing(null)}
          onDone={refresh}
        />
      ) : null}
    </div>
  );
}
