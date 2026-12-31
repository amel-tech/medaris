import { Skeleton } from "@medaris/ui/mds/skeleton";
import { DEFAULT_TIME_ZONE, resolveTimeZone } from "@medaris/utils";
import { getLocale } from "next-intl/server";
import { env } from "~/env";
import {
  CODES,
  holds,
  PAGE_CODES,
  pageGate,
  readCoursePermissions,
} from "~/features/account/course-permissions";
import { getViewer } from "~/features/account/reads";
import { PageProblem } from "~/features/shell/components/page-problem";
import { getMessages } from "~/lib/i18n/messages";
import { readOnce } from "~/lib/tedrisat-read";
import { streamsOf } from "../../sessions/sessions";
import { recordingWeeks } from "../recordings";
import { RecordingsTable } from "./recordings-table";

/**
 * Ders kayıtları: the course's sessions by week with the recording each one
 * holds, and where staff add one, by uploading its video to Bunny Stream from
 * the browser or by pasting its link. The page opens for a caller who holds
 * `recording.manage` or `recording.upload` in this course, read from
 * `GET /courses/:id/my-permissions`; anyone else gets "Bu sayfaya izniniz
 * yok", and a permissions read that failed is the retry state. Each control
 * is drawn for the code its route asks: pasting a link and "Düzenle" for
 * `recording.manage`, the upload and its "Devam et" for `recording.upload`,
 * which also reaches "Düzenle" on a link, to upload its video in its place.
 * The recordings are read with the same caller, who holds one of them and so
 * reads the course's content: every recording is listed, whatever its
 * visibility, and a PROCESSING one has no link yet. The API still decides
 * every write, and its refusal is worded from the code.
 *
 * "Yayını kayıt olarak ekle" (MDRS-283) adds a session's live stream as its
 * recording through the same route as a pasted link, so it is
 * `recording.manage`; the stream links are read only for a caller who also
 * holds `session.live_link` (the only one they are sent to). Without it, or
 * when that read fails, the button is left out and the rest stays.
 *
 * When talebe may watch each recording (MDRS-288) is read from the course,
 * and typed and written on the course's clock, not the viewer's.
 */
export async function RecordingsPage({ courseId }: { courseId: string }) {
  const [t, locale, me, course, permissions, recordings] = await Promise.all([
    getMessages("nazar"),
    getLocale(),
    getViewer(),
    readOnce("the course", (api) =>
      api.courses.getCourseById({ id: courseId })
    ),
    readCoursePermissions(courseId),
    readOnce("the course's recordings", (api) =>
      api.lessons.listCourseRecordings({ id: courseId })
    ),
  ]);
  const timeZone = resolveTimeZone(me?.timeZone, DEFAULT_TIME_ZONE);
  const gate = pageGate([course], permissions, PAGE_CODES.recordings);
  const held = permissions.status === "ok" ? permissions.data : null;
  const can = {
    manage: held !== null && holds(held, CODES.recordingManage),
    upload: held !== null && holds(held, CODES.recordingUpload),
  };
  const streams =
    gate === "ok" &&
    can.manage &&
    held !== null &&
    holds(held, CODES.sessionLiveLink)
      ? await readOnce("the course's live stream links", (api) =>
          api.lessons.listCourseLiveStreams({ id: courseId })
        )
      : null;
  const problem =
    gate !== "ok"
      ? gate
      : recordings.status !== "ok"
        ? recordings.status
        : null;

  return (
    <>
      <header className="flex max-inline-measure flex-col gap-1">
        <h1 className="mds-h1">{t("Recordings.title")}</h1>
        {course.status === "ok" ? (
          <p className="mds-body-sm text-neutral-muted">
            {t("Recordings.subtitle", { name: course.data.title })}
          </p>
        ) : null}
        {problem === null ? (
          <p className="mds-body-sm text-neutral-muted">
            {t(can.upload ? "Recordings.upload.note" : "Recordings.note")}
          </p>
        ) : null}
      </header>
      {course.status !== "ok" || recordings.status !== "ok" || problem ? (
        <PageProblem
          status={problem === "forbidden" ? "forbidden" : "failed"}
          failed={{
            title: t("Recordings.loadFailedTitle"),
            text: t("Recordings.loadFailed"),
          }}
        />
      ) : (
        <RecordingsTable
          courseId={courseId}
          blocks={recordingWeeks(
            course.data,
            recordings.data,
            streams?.status === "ok" ? streamsOf(streams.data) : {}
          )}
          closed={course.data.isClosed}
          can={can}
          locale={locale}
          timeZone={timeZone}
          courseTimeZone={resolveTimeZone(
            course.data.timeZone,
            DEFAULT_TIME_ZONE
          )}
          tedrisUrl={env.TEDRIS_URL || null}
        />
      )}
    </>
  );
}

/** The page while the course is read: the shell stays, and the tables are bars. */
export async function RecordingsLoading() {
  const t = await getMessages("nazar.Shell");
  return (
    <output className="flex flex-col gap-section" aria-busy="true">
      <span className="mds-visually-hidden">{t("loadingLabel")}</span>
      <Skeleton width="12rem" height="2.5rem" />
      {[0, 1, 2, 3, 4].map((row) => (
        <Skeleton key={row} height="3rem" />
      ))}
    </output>
  );
}
