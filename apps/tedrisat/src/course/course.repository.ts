import type { ScopeRef } from "@medaris/common";
import type { HocaUnvan } from "@medaris/utils/src/hoca-unvan.js";
import { Injectable } from "@nestjs/common";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { courseParents, recordHide } from "../archive/hide-audit";
import type { HideLevel } from "../archive/hide-level";
import {
  type CourseRestoreOutcome,
  restoreCourseIn,
} from "../archive/restore-course";
import { DatabaseService } from "../database/database.service";
import { passiveScopesOf } from "../database/passive-courses";
import {
  holdsIn,
  isHeld,
  setCourseImam,
  syncMuderrisAssignments,
} from "../database/role-assignments";
import { auditLog } from "../database/schema/audit.schema";
import {
  courseMuderris,
  courseResources,
  courses,
  courseWeeks,
  enrollments,
  lessonResources,
  lessons,
} from "../database/schema/course.schema";
import { kosks } from "../database/schema/kosk.schema";
import { lessonExams } from "../database/schema/lesson-exam.schema";
import {
  madrasahSettings,
  madrasahs,
} from "../database/schema/madrasah.schema";
import { onlineExams } from "../database/schema/online-exam.schema";
import {
  ASSIGNED_ROLES,
  roleAssignments,
} from "../database/schema/role-assignment.schema";
import { SCOPE_TYPES } from "../database/schema/scope-type.schema";
import { users } from "../database/schema/user.schema";
import { partnerActorName } from "../integration/domain/partner-actor";
import {
  claimUpload,
  enqueueStorageDeletions,
} from "../storage/storage-deletions";
import type { IStoredFile } from "../storage/stored-file";
import {
  ICourse,
  ICourseBadgeCounts,
  ICourseDetail,
  ICourseRef,
  ICourseRepository,
  ICourseSummary,
  ICreateCourse,
  ICreateLesson,
  ICreateLessonResource,
  ICreateMuderris,
  ICreateSessionBatch,
  IEnrolledCourse,
  IEnrollment,
  IEnrollOptions,
  ILessonMutation,
  ILessonResource,
  IMuderris,
  IPendingEnrollment,
  IRejectEnrollment,
  IRemovedEnrollment,
  IRemoveEnrollment,
  IReplaceCourse,
  IResource,
  ISessionBatchResult,
  ISessionBatchWeek,
  IUpdateCourse,
  IUpdateLesson,
  IWeekHide,
} from "./course.repository.interface";
import {
  deleteSession,
  IPurgeCounts,
  purgeCourses,
  recordDeletion,
  Tx,
} from "./course-purge";
import { BULK_ENROLLMENT_ACTION } from "./domain/bulk-enrollment";
import { ROSTER_READ_ACTION } from "./domain/course-content";
import { CourseStatus } from "./domain/course-status.enum";
import { EnrollmentStatus } from "./domain/enrollment-status.enum";
import { EXAM_DEFAULT_MAX_SCORE, ExamFormat } from "./domain/exam";
import { LessonType } from "./domain/lesson-type.enum";
import {
  courseResourceOf,
  lessonResourceOf,
  storedFileOf,
} from "./domain/resource-file";
import { sessionAttendance, withoutAccessSql } from "./domain/session-access";
import {
  type IDatedWeek,
  localDateOf,
  placeInWeeks,
} from "./domain/weekly-pattern";
import { CourseNotFoundError } from "./errors/course-not-found.error";
import { CourseVersionConflictError } from "./errors/course-version-conflict.error";
import { LessonAlreadyCancelledError } from "./errors/lesson-already-cancelled.error";
import { LessonNotFoundError } from "./errors/lesson-not-found.error";
import { LessonReplacementInvalidError } from "./errors/lesson-replacement-invalid.error";
import { LessonReplacementTakenError } from "./errors/lesson-replacement-taken.error";
import { ResourceIsFileError } from "./errors/resource-is-file.error";
import { ResourceUrlRequiredError } from "./errors/resource-url-required.error";
import { WeekNotFoundError } from "./errors/week-not-found.error";
import { findLessonAssignments } from "./lesson-assignment.repository";
import { findLessonExams } from "./lesson-exams";

/**
 * The deprecated free-text `duration`, kept in step with `durationMinutes`
 * (MDRS-110) so that rolling back past migration 0019 shows every lesson's
 * current length. Goes away with the migration that drops the column.
 */
const legacyDuration = (
  minutes: number | null | undefined
): string | null | undefined => (minutes == null ? minutes : `${minutes} dk`);

/**
 * The caller's own enrollment row, or none for a caller with no token
 * (MDRS-122) — said as `false` rather than left to how `user_id = NULL`
 * compares.
 */
const enrollmentOf = (
  column: typeof enrollments.userId,
  userId: string | null
) => (userId === null ? sql`false` : eq(column, userId));

/** What a syllabus write reads back off the course row it locked. */
interface ICourseStamp {
  version: number;
  /** The course's in-person mark, which a lesson without its own follows (MDRS-283). */
  inPerson: boolean;
}

/**
 * The earliest session still ahead that stands (a cancelled one does not
 * count), with the number of the week it falls in (MDRS-159).
 */
export function nextSessionOf(
  weeks: {
    weekNumber: number;
    lessons: { scheduledAt: Date | null; cancelledAt: Date | null }[];
  }[],
  now: Date
): { at: Date; weekNumber: number } | null {
  let next: { at: Date; weekNumber: number } | null = null;
  for (const week of weeks) {
    for (const lesson of week.lessons) {
      const at = lesson.scheduledAt;
      if (at === null || lesson.cancelledAt !== null || at <= now) continue;
      if (next === null || at < next.at) {
        next = { at, weekNumber: week.weekNumber };
      }
    }
  }
  return next;
}

@Injectable()
export class CourseRepository implements ICourseRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db() {
    return this.databaseService.db;
  }

  /**
   * The medrese each course is opened by, by id, and the courses' imams as
   * `courseId:userId` keys (MDRS-159): two small reads over the course ids,
   * not a wider join.
   */
  private async madrasahsAndImamsOf(
    rows: { id: string; madrasahId: string | null }[]
  ): Promise<{ madrasahName: Map<string, string>; imamKeys: Set<string> }> {
    const madrasahIds = [
      ...new Set(rows.flatMap((r) => (r.madrasahId ? [r.madrasahId] : []))),
    ];
    const [madrasahRows, imamRows]: [
      { id: string; name: string }[],
      { courseId: string | null; userId: string }[],
    ] = await Promise.all([
      madrasahIds.length === 0
        ? Promise.resolve([])
        : this.db
            .select({ id: madrasahs.id, name: madrasahs.name })
            .from(madrasahs)
            .where(inArray(madrasahs.id, madrasahIds)),
      rows.length === 0
        ? Promise.resolve([])
        : this.db
            .select({
              courseId: roleAssignments.scopeId,
              userId: roleAssignments.userId,
            })
            .from(roleAssignments)
            .where(
              and(
                eq(roleAssignments.role, ASSIGNED_ROLES.MUDERRIS),
                eq(roleAssignments.isImam, true),
                inArray(
                  roleAssignments.scopeId,
                  rows.map((r) => r.id)
                ),
                isHeld()
              )
            ),
    ]);
    return {
      madrasahName: new Map(madrasahRows.map((m) => [m.id, m.name])),
      imamKeys: new Set(imamRows.map((i) => `${i.courseId}:${i.userId}`)),
    };
  }

  async findSummariesByKosk(
    koskId: string,
    userId: string | null,
    includeDrafts: boolean,
    archived = false
  ): Promise<ICourseSummary[]> {
    const rows = await this.db.query.courses.findMany({
      // DRAFT and unlisted (MDRS-248) courses are only on the köşk managers'
      // shelf (`includeDrafts`); everyone else finds an unlisted course by its
      // link alone. `archived` picks the list: live courses, or the hidden
      // ones for the "Arşiv" view (MDRS-124) — never both, so a hidden course
      // is in no ordinary list.
      where: and(
        eq(courses.koskId, koskId),
        archived ? isNotNull(courses.archivedAt) : isNull(courses.archivedAt),
        includeDrafts ? undefined : eq(courses.status, CourseStatus.PUBLISHED),
        includeDrafts ? undefined : eq(courses.isUnlisted, false)
      ),
      with: {
        weeks: {
          where: (w, { isNull }) => isNull(w.archivedAt),
          with: { lessons: { where: (l, { isNull }) => isNull(l.archivedAt) } },
        },
        muderris: { orderBy: (m, { asc }) => [asc(m.orderIndex), asc(m.id)] },
        resources: true,
        enrollments: { where: (e) => enrollmentOf(e.userId, userId) },
      },
    });

    const { madrasahName, imamKeys } = await this.madrasahsAndImamsOf(rows);
    const now = new Date();

    return rows.map((row) => {
      const { weeks, resources, enrollments: enr, ...course } = row;
      return {
        ...course,
        weekCount: weeks.length,
        lessonCount: weeks.reduce((sum, w) => sum + w.lessons.length, 0),
        resourceCount: resources.length,
        muderris: row.muderris.map((m) => ({
          ...m,
          isImam: m.userId !== null && imamKeys.has(`${row.id}:${m.userId}`),
        })),
        enrollment: enr[0] ?? null,
        madrasah:
          row.madrasahId && madrasahName.has(row.madrasahId)
            ? {
                id: row.madrasahId,
                name: madrasahName.get(row.madrasahId) as string,
              }
            : null,
        nextSessionAt: nextSessionOf(weeks, now)?.at ?? null,
      };
    });
  }

  async findDetailById(
    id: string,
    userId: string | null
  ): Promise<ICourseDetail | null> {
    const row = await this.db.query.courses.findFirst({
      where: eq(courses.id, id),
      with: {
        weeks: {
          columns: { archivedAt: false },
          where: (w, { isNull }) => isNull(w.archivedAt),
          orderBy: (w, { asc }) => [asc(w.weekNumber)],
          with: {
            lessons: {
              // `duration` is the deprecated free text (MDRS-110).
              columns: { archivedAt: false, duration: false },
              where: (l, { isNull }) => isNull(l.archivedAt),
              orderBy: (l, { asc }) => [asc(l.orderIndex)],
              // The session's own resources (MDRS-286); the content rule
              // decides who is sent their links.
              with: {
                resources: {
                  orderBy: (r, { asc }) => [asc(r.orderIndex), asc(r.id)],
                },
              },
            },
          },
        },
        muderris: { orderBy: (m, { asc }) => [asc(m.orderIndex), asc(m.id)] },
        resources: { orderBy: (r, { asc }) => [asc(r.orderIndex)] },
        enrollments: { where: (e) => enrollmentOf(e.userId, userId) },
      },
    });

    if (!row) return null;
    const { enrollments: enr, weeks, ...course } = row;
    const lessonIds = weeks.flatMap((week) =>
      week.lessons.map((lesson) => lesson.id)
    );
    const [{ madrasahName, imamKeys }, assignments, exams] = await Promise.all([
      this.madrasahsAndImamsOf([row]),
      // Each session's homework, apart from its resources; the content rule
      // decides who is sent it.
      findLessonAssignments(this.db, lessonIds),
      // Which sessions are exams (MDRS-248); content like the homework.
      findLessonExams(this.db, lessonIds),
    ]);
    return {
      ...course,
      // The stream link is read only to say whether there is one (MDRS-283):
      // the detail never carries the link itself, whoever reads it.
      weeks: weeks.map((week) => ({
        ...week,
        lessons: week.lessons.map(
          ({ liveStreamUrl, inPersonOverride, resources, ...lesson }) => ({
            ...lesson,
            ...sessionAttendance(
              { liveStreamUrl, inPersonOverride },
              row.inPerson
            ),
            resources: resources.map(lessonResourceOf),
            assignment: assignments.get(lesson.id) ?? null,
            exam: exams.get(lesson.id) ?? null,
          })
        ),
      })),
      // A file's storage key stays here (MDRS-287): the detail carries its
      // name, type, size and download route.
      resources: row.resources.map(courseResourceOf),
      muderris: row.muderris.map((m) => ({
        ...m,
        isImam: m.userId !== null && imamKeys.has(`${row.id}:${m.userId}`),
      })),
      enrollment: enr[0] ?? null,
      madrasah:
        row.madrasahId && madrasahName.has(row.madrasahId)
          ? {
              id: row.madrasahId,
              name: madrasahName.get(row.madrasahId) as string,
            }
          : null,
    };
  }

  async findEnrolledByUser(
    userId: string,
    includePending = false,
    includeRevoked = false
  ): Promise<IEnrolledCourse[]> {
    const now = new Date();
    // A revoked seat is not a course the talebe is in (MDRS-161); Derslerim
    // asks for it on its own, to list it apart.
    const left = [
      ...(includePending ? [] : [EnrollmentStatus.PENDING]),
      ...(includeRevoked ? [] : [EnrollmentStatus.REVOKED]),
    ];
    const rows = await this.db.query.enrollments.findMany({
      where: and(
        eq(enrollments.userId, userId),
        left.length > 0 ? notInArray(enrollments.status, left) : undefined
      ),
      with: {
        course: {
          with: {
            kosk: { columns: { name: true, archivedAt: true } },
            weeks: {
              where: (w, { isNull }) => isNull(w.archivedAt),
              with: {
                lessons: {
                  columns: { id: true, scheduledAt: true, cancelledAt: true },
                  where: (l, { isNull }) => isNull(l.archivedAt),
                },
              },
            },
            muderris: {
              orderBy: (m, { asc }) => [asc(m.orderIndex), asc(m.id)],
            },
          },
        },
      },
      orderBy: (e, { asc }) => [asc(e.createdAt)],
    });

    // A hidden course drops out of its talebe's list too (MDRS-124), and so
    // does every course of a hidden köşk (MDRS-143); the enrollment row stays,
    // so restoring the course or the köşk brings it back.
    const live = rows.filter(
      (row) =>
        row.course.archivedAt === null && row.course.kosk.archivedAt === null
    );
    const { madrasahName, imamKeys } = await this.madrasahsAndImamsOf(
      live.map((row) => row.course)
    );
    return live.map((row) => {
      const { kosk, weeks, muderris, ...course } = row.course;
      return {
        ...course,
        koskName: kosk.name,
        madrasahName: course.madrasahId
          ? (madrasahName.get(course.madrasahId) ?? null)
          : null,
        weekCount: weeks.length,
        lessonCount: weeks.reduce((sum, w) => sum + w.lessons.length, 0),
        muderris: muderris.map((m) => ({
          ...m,
          isImam: m.userId !== null && imamKeys.has(`${course.id}:${m.userId}`),
        })),
        nextSession: nextSessionOf(weeks, now),
        enrollment: {
          userId: row.userId,
          courseId: row.courseId,
          studentName: row.studentName,
          studentEmail: row.studentEmail,
          progress: row.progress,
          status: row.status,
          completedAt: row.completedAt,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        },
      };
    });
  }

  async create(course: ICreateCourse): Promise<ICourseDetail> {
    const { weeks, muderris, imamUserId, resources, ...courseData } = course;

    const courseId = await this.db.transaction(async (tx) => {
      const [createdCourse] = await tx
        .insert(courses)
        .values(courseData)
        .returning();

      if (muderris?.length) {
        await tx.insert(courseMuderris).values(
          muderris.map((m, i) => ({
            courseId: createdCourse.id,
            userId: m.userId,
            name: m.name,
            title: m.title,
            bio: m.bio,
            avatarHue: m.avatarHue,
            unvan: m.unvan ?? null,
            orderIndex: i,
          }))
        );
        await syncMuderrisAssignments(tx, createdCourse.id, course.authorId);
        if (imamUserId) await setCourseImam(tx, createdCourse.id, imamUserId);
      }

      if (resources?.length) {
        await tx.insert(courseResources).values(
          resources.map((r, i) => ({
            courseId: createdCourse.id,
            name: r.name,
            meta: r.meta,
            type: r.type,
            url: r.url,
            orderIndex: i,
          }))
        );
      }

      for (const [wi, week] of (weeks ?? []).entries()) {
        const [createdWeek] = await tx
          .insert(courseWeeks)
          .values({
            courseId: createdCourse.id,
            weekNumber: week.weekNumber,
            title: week.title,
            summary: week.summary,
            orderIndex: wi,
          })
          .returning();

        if (week.lessons?.length) {
          const created = await tx
            .insert(lessons)
            .values(
              week.lessons.map((l, li) => ({
                weekId: createdWeek.id,
                title: l.title,
                type: l.type,
                durationMinutes: l.durationMinutes,
                duration: legacyDuration(l.durationMinutes),
                kaynak: l.kaynak,
                scheduledAt: l.scheduledAt,
                meetingUrl: l.meetingUrl,
                agenda: l.agenda,
                isPreview: l.isPreview ?? false,
                inPersonOverride: l.inPersonOverride,
                orderIndex: li,
              }))
            )
            .returning({ id: lessons.id, orderIndex: lessons.orderIndex });
          // Matched by position in the week, which each row was given above,
          // rather than by the order RETURNING happens to list them in.
          for (const row of created) {
            const sent = week.lessons[row.orderIndex]?.resources;
            if (sent?.length) {
              await this.writeLessonResources(tx, row.id, sent, {
                courseId: createdCourse.id,
                actorId: course.authorId,
              });
            }
          }
        }
      }

      return createdCourse.id;
    });

    // authorId is the creator; enrollment is irrelevant at creation time.
    const detail = await this.findDetailById(courseId, course.authorId);
    return detail as ICourseDetail;
  }

  async replace(
    id: string,
    userId: string,
    data: IReplaceCourse,
    level?: HideLevel
  ): Promise<ICourseDetail> {
    const {
      weeks = [],
      muderris,
      resources = [],
      version: expectedVersion,
      ...courseData
    } = data;

    await this.db.transaction(async (tx) => {
      // The version check and the bump are one conditional UPDATE, so the
      // row lock it takes serialises concurrent saves: of two PUTs carrying
      // the same version, the second re-evaluates its WHERE after the first
      // commits, matches nothing, and is refused before it writes anything.
      await this.bumpVersion(tx, id, expectedVersion, courseData);

      // ---- müderris: upsert by id, delete the rest ----
      // Left out of the payload, the team is left alone (MDRS-136).
      if (muderris !== undefined) {
        await this.replaceMuderris(tx, id, muderris, userId);
      }

      // ---- resources: upsert by id, delete the rest ----
      const existingResources = await tx
        .select()
        .from(courseResources)
        .where(eq(courseResources.courseId, id));
      const resourcesKeep = new Set(
        resources.map((r) => r.id).filter((x): x is string => Boolean(x))
      );
      const resourcesToDelete = existingResources.filter(
        (e) => !resourcesKeep.has(e.id)
      );
      if (resourcesToDelete.length) {
        await tx.delete(courseResources).where(
          inArray(
            courseResources.id,
            resourcesToDelete.map((e) => e.id)
          )
        );
        // A file taken off the list goes from storage too (MDRS-287).
        await this.letFilesGo(tx, resourcesToDelete, {
          courseId: id,
          actorId: userId,
          via: "course.replace",
        });
      }
      const existingById = new Map(existingResources.map((e) => [e.id, e]));
      for (const [i, r] of resources.entries()) {
        const kept = r.id ? existingById.get(r.id) : undefined;
        const values = {
          courseId: id,
          name: r.name,
          meta: r.meta,
          type: r.type,
          url: r.url,
          orderIndex: i,
        };
        if (kept && storedFileOf(kept)) {
          // A file keeps its file (MDRS-287); only its label and place change.
          if (r.url) throw new ResourceIsFileError(kept.id);
          const { url: _url, ...label } = values;
          await tx
            .update(courseResources)
            .set(label)
            .where(eq(courseResources.id, kept.id));
        } else if (kept) {
          await tx
            .update(courseResources)
            .set(values)
            .where(eq(courseResources.id, kept.id));
        } else {
          await tx.insert(courseResources).values(values);
        }
      }

      // ---- weeks + lessons (MDRS-95) ----
      // Nothing below deletes a week or a lesson. A lesson's id must survive
      // every edit that keeps the lesson — recordings and calendar events
      // point at it and the foreign keys under a lesson cascade — so:
      //   * existing lessons are matched against the whole course, not per
      //     week, and a lesson that moves weeks is UPDATEd with a new weekId;
      //   * a lesson missing from the payload is archived, not deleted;
      //   * a week missing from the payload is archived after its lessons
      //     have been moved out, so the cascade from `course_weeks` never
      //     fires either.
      const now = new Date();
      const existingWeeks = await tx
        .select({ id: courseWeeks.id, title: courseWeeks.title })
        .from(courseWeeks)
        .where(
          and(eq(courseWeeks.courseId, id), isNull(courseWeeks.archivedAt))
        );
      const existingWeekIds = new Set(existingWeeks.map((w) => w.id));

      const existingLessons = await tx
        .select({
          id: lessons.id,
          title: lessons.title,
          weekId: lessons.weekId,
        })
        .from(lessons)
        .innerJoin(courseWeeks, eq(lessons.weekId, courseWeeks.id))
        .where(and(eq(courseWeeks.courseId, id), isNull(lessons.archivedAt)));
      const unclaimedLessonIds = new Set(existingLessons.map((l) => l.id));

      const keptWeekIds = new Set<string>();
      for (const [wi, week] of weeks.entries()) {
        const weekValues = {
          courseId: id,
          weekNumber: week.weekNumber,
          title: week.title,
          summary: week.summary,
          orderIndex: wi,
        };

        let weekId: string;
        // `keptWeekIds` guards against the same week id appearing twice in
        // one payload: the second occurrence becomes a new week.
        if (
          week.id &&
          existingWeekIds.has(week.id) &&
          !keptWeekIds.has(week.id)
        ) {
          await tx
            .update(courseWeeks)
            .set({ ...weekValues, updatedAt: now })
            .where(eq(courseWeeks.id, week.id));
          weekId = week.id;
        } else {
          const [createdWeek] = await tx
            .insert(courseWeeks)
            .values(weekValues)
            .returning({ id: courseWeeks.id });
          weekId = createdWeek.id;
        }
        keptWeekIds.add(weekId);

        for (const [li, l] of (week.lessons ?? []).entries()) {
          const lessonValues = {
            weekId,
            title: l.title,
            type: l.type,
            // A full replace: a lesson sent without a length has none, rather
            // than keeping the one it had (an undefined key is not SET).
            durationMinutes: l.durationMinutes ?? null,
            duration: legacyDuration(l.durationMinutes ?? null),
            kaynak: l.kaynak,
            scheduledAt: l.scheduledAt,
            meetingUrl: l.meetingUrl,
            agenda: l.agenda,
            isPreview: l.isPreview ?? false,
            // Absent keeps the session's own mark, null clears it (MDRS-283).
            inPersonOverride: l.inPersonOverride,
            orderIndex: li,
          };
          // Deleting from the set as ids are claimed does two jobs: what is
          // left afterwards is exactly the set to archive, and a lesson id
          // repeated within the payload is only reused once.
          if (l.id && unclaimedLessonIds.delete(l.id)) {
            await tx
              .update(lessons)
              .set({ ...lessonValues, updatedAt: now })
              .where(eq(lessons.id, l.id));
            // Left out, the session's resources stay as they are (MDRS-286).
            if (l.resources != null) {
              await this.writeLessonResources(tx, l.id, l.resources, {
                courseId: id,
                actorId: userId,
              });
            }
          } else {
            const [inserted] = await tx
              .insert(lessons)
              .values(lessonValues)
              .returning({ id: lessons.id });
            if (l.resources?.length) {
              await this.writeLessonResources(tx, inserted.id, l.resources, {
                courseId: id,
                actorId: userId,
              });
            }
          }
        }
      }

      if (unclaimedLessonIds.size) {
        await tx
          .update(lessons)
          .set({
            archivedAt: now,
            archivedBy: userId,
            archivedLevel: level ?? null,
            updatedAt: now,
          })
          .where(inArray(lessons.id, [...unclaimedLessonIds]));
      }

      const weeksToArchive = [...existingWeekIds].filter(
        (weekId) => !keptWeekIds.has(weekId)
      );
      if (weeksToArchive.length) {
        await tx
          .update(courseWeeks)
          .set({
            archivedAt: now,
            archivedBy: userId,
            archivedLevel: level ?? null,
            updatedAt: now,
          })
          .where(inArray(courseWeeks.id, weeksToArchive));
      }

      // One audit row per week dropped, counting the sessions that went with
      // it, and one per session dropped from a week that stays (MDRS-143).
      if (unclaimedLessonIds.size || weeksToArchive.length) {
        const where = await courseParents(tx, id);
        const dropped = existingLessons.filter((l) =>
          unclaimedLessonIds.has(l.id)
        );
        const weekTitles = new Map(existingWeeks.map((w) => [w.id, w.title]));
        const hidden = {
          actorId: userId,
          verb: "hide",
          level: level ?? SCOPE_TYPES.COURSE,
          courseId: id,
          ...where,
        } as const;
        for (const weekId of weeksToArchive) {
          await recordHide(tx, {
            ...hidden,
            entity: "week",
            entityId: weekId,
            title: weekTitles.get(weekId) ?? "",
            extra: {
              sessions: dropped.filter((l) => l.weekId === weekId).length,
              via: "course.replace",
            },
          });
        }
        for (const lesson of dropped) {
          if (weeksToArchive.includes(lesson.weekId)) continue;
          await recordHide(tx, {
            ...hidden,
            entity: "session",
            entityId: lesson.id,
            title: lesson.title,
            weekId: lesson.weekId,
            extra: { via: "course.replace" },
          });
        }
      }
    });

    return (await this.findDetailById(id, userId)) as ICourseDetail;
  }

  /**
   * Bumps the course's `version` (and applies `set`, if any) and returns the
   * new value, with the course's in-person mark, which a written lesson's
   * answer needs (MDRS-283). With `expectedVersion`, only a course still at
   * that version is written; anything else is a conflict. Without it the bump is
   * unconditional — used by the session-level writes that take no token, so
   * that a whole-course PUT loaded before them is still refused afterwards.
   *
   * Callers run this FIRST in their transaction: it takes the course row's
   * lock, which is what serialises every syllabus write against every other.
   */
  private async bumpVersion(
    tx: Tx,
    courseId: string,
    expectedVersion: number | undefined,
    set: Partial<typeof courses.$inferInsert> = {}
  ): Promise<ICourseStamp> {
    const [row] = await tx
      .update(courses)
      .set({
        ...set,
        version: sql`${courses.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        expectedVersion === undefined
          ? eq(courses.id, courseId)
          : and(eq(courses.id, courseId), eq(courses.version, expectedVersion))
      )
      .returning({ version: courses.version, inPerson: courses.inPerson });
    if (row) return row;

    if (expectedVersion !== undefined) {
      const [exists] = await tx
        .select({ id: courses.id })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1);
      if (exists) {
        throw new CourseVersionConflictError(courseId, expectedVersion);
      }
    }
    throw new CourseNotFoundError(courseId);
  }

  /** Throws unless `weekId` is a live (unarchived) week of `courseId`. */
  private async assertLiveWeek(
    tx: Tx,
    courseId: string,
    weekId: string
  ): Promise<void> {
    const [week] = await tx
      .select({ id: courseWeeks.id })
      .from(courseWeeks)
      .where(
        and(
          eq(courseWeeks.id, weekId),
          eq(courseWeeks.courseId, courseId),
          isNull(courseWeeks.archivedAt)
        )
      )
      .limit(1);
    if (!week) throw new WeekNotFoundError(weekId, courseId);
  }

  /** The order index that places a lesson after every live one in the week. */
  private async nextOrderIndex(tx: Tx, weekId: string): Promise<number> {
    const [row] = await tx
      .select({ last: max(lessons.orderIndex) })
      .from(lessons)
      .where(and(eq(lessons.weekId, weekId), isNull(lessons.archivedAt)));
    return (row?.last ?? -1) + 1;
  }

  /** The course of a live (unarchived) lesson; throws if there is none. */
  private async findLiveLessonCourseId(
    tx: Tx,
    lessonId: string
  ): Promise<string> {
    const [row] = await tx
      .select({ courseId: courseWeeks.courseId })
      .from(lessons)
      .innerJoin(courseWeeks, eq(lessons.weekId, courseWeeks.id))
      .where(and(eq(lessons.id, lessonId), isNull(lessons.archivedAt)))
      .limit(1);
    if (!row) throw new LessonNotFoundError(lessonId);
    return row.courseId;
  }

  private toLessonMutation(
    row: typeof lessons.$inferSelect,
    course: ICourseStamp,
    resources: ILessonResource[]
  ): ILessonMutation {
    return {
      id: row.id,
      weekId: row.weekId,
      title: row.title,
      type: row.type,
      durationMinutes: row.durationMinutes,
      kaynak: row.kaynak,
      scheduledAt: row.scheduledAt,
      meetingUrl: row.meetingUrl,
      agenda: row.agenda,
      isPreview: row.isPreview,
      orderIndex: row.orderIndex,
      cancelledAt: row.cancelledAt,
      cancelReason: row.cancelReason,
      replacementLessonId: row.replacementLessonId,
      ...sessionAttendance(row, course.inPerson),
      resources,
      recordingAvailableAt: row.recordingAvailableAt,
      courseVersion: course.version,
    };
  }

  /**
   * Writes a session's own resources as `sent` lists them (MDRS-286), inside
   * the caller's transaction: a row whose id is one of this lesson's is kept
   * and rewritten whole, any other row is added, and a stored row the list
   * leaves out is deleted. The order is the list's.
   *
   * Since MDRS-287 a stored row may be a file: it keeps its file and takes no
   * `url` (RESOURCE_IS_FILE), and once left out its object is marked for
   * removal from storage and the removal goes to `audit_log`. A stored link
   * sent without `url` keeps its link; a row the list adds is a link and
   * needs one (RESOURCE_URL_REQUIRED), as files are added by their upload.
   */
  private async writeLessonResources(
    tx: Tx,
    lessonId: string,
    sent: readonly ICreateLessonResource[],
    context: { courseId: string; actorId: string | null }
  ): Promise<void> {
    const stored = new Map(
      (
        await tx
          .select()
          .from(lessonResources)
          .where(eq(lessonResources.lessonId, lessonId))
      ).map((r) => [r.id, r])
    );
    // Each stored id is claimed once; a repeat in the list is a new row.
    const kept = new Set<string>();
    const rows = sent.map((r, orderIndex) => {
      const id = r.id && stored.has(r.id) && !kept.has(r.id) ? r.id : null;
      if (id) kept.add(id);
      const label = {
        lessonId,
        name: r.name,
        meta: r.meta ?? null,
        orderIndex,
      };
      const row = id ? stored.get(id) : undefined;
      if (row && storedFileOf(row)) {
        if (r.url) throw new ResourceIsFileError(row.id);
        return { id, values: label };
      }
      const url = r.url || row?.url;
      if (!url) throw new ResourceUrlRequiredError();
      return { id, values: { ...label, url } };
    });
    const dropped = [...stored.values()].filter((r) => !kept.has(r.id));
    if (dropped.length) {
      await tx.delete(lessonResources).where(
        inArray(
          lessonResources.id,
          dropped.map((r) => r.id)
        )
      );
      await this.letFilesGo(tx, dropped, {
        ...context,
        lessonId,
        via: "lesson.resources",
      });
    }
    for (const { id, values } of rows) {
      if (id) {
        await tx
          .update(lessonResources)
          .set(values)
          .where(eq(lessonResources.id, id));
      } else {
        await tx.insert(lessonResources).values(values);
      }
    }
  }

  /**
   * The removed resources that were files (MDRS-287): their objects are
   * marked for removal from storage, in the transaction that removed the
   * rows, and each removal is written to `audit_log` as
   * `resource.file_delete`.
   */
  private async letFilesGo(
    tx: Tx,
    removed: readonly {
      id: string;
      name: string;
      storageKey: string | null;
      fileName: string | null;
      contentType: string | null;
      sizeBytes: number | null;
    }[],
    context: {
      courseId: string;
      lessonId?: string;
      actorId: string | null;
      via: string;
    }
  ): Promise<void> {
    const files = removed.flatMap((row) => {
      const file = storedFileOf(row);
      return file ? [{ row, file }] : [];
    });
    if (files.length === 0) return;
    await enqueueStorageDeletions(
      tx,
      files.map(({ file }) => file.storageKey),
      "resource.remove"
    );
    const { actorId } = context;
    if (actorId === null) return;
    await tx.insert(auditLog).values(
      files.map(({ row, file }) => ({
        actorId,
        action: "resource.file_delete",
        entity: "resource",
        entityId: row.id,
        details: {
          courseId: context.courseId,
          ...(context.lessonId ? { lessonId: context.lessonId } : {}),
          name: row.name,
          fileName: file.fileName,
          contentType: file.contentType,
          sizeBytes: file.sizeBytes,
          via: context.via,
        },
      }))
    );
  }

  /** A session's own resources in order (MDRS-286), for a write's answer. */
  private async lessonResourcesOf(
    tx: Tx,
    lessonId: string
  ): Promise<ILessonResource[]> {
    return (
      await tx
        .select()
        .from(lessonResources)
        .where(eq(lessonResources.lessonId, lessonId))
        .orderBy(lessonResources.orderIndex, lessonResources.id)
    ).map(lessonResourceOf);
  }

  /**
   * Adds a file as the last of the course's resources (MDRS-287), once its
   * object is in storage: the row, the upload's claim on the object
   * (`claimUpload`) and its `audit_log` row (`resource.file_upload`) in one
   * transaction. The course's version is bumped, like every write to the
   * course, so an editor holding the old one reloads before a whole-course
   * save could drop the new row; the answer carries the new version.
   */
  async addCourseResourceFile(
    courseId: string,
    input: {
      name: string;
      meta: string | null;
      file: IStoredFile;
      actorId: string;
    }
  ): Promise<{ resource: IResource; courseVersion: number }> {
    return this.db.transaction(async (tx) => {
      const { version } = await this.bumpVersion(tx, courseId, undefined);
      const [last] = await tx
        .select({ at: max(courseResources.orderIndex) })
        .from(courseResources)
        .where(eq(courseResources.courseId, courseId));
      const [row] = await tx
        .insert(courseResources)
        .values({
          courseId,
          name: input.name,
          meta: input.meta,
          ...input.file,
          orderIndex: (last?.at ?? -1) + 1,
        })
        .returning();
      await claimUpload(tx, input.file.storageKey);
      await tx.insert(auditLog).values({
        actorId: input.actorId,
        action: "resource.file_upload",
        entity: "resource",
        entityId: row.id,
        details: {
          courseId,
          name: row.name,
          fileName: input.file.fileName,
          contentType: input.file.contentType,
          sizeBytes: input.file.sizeBytes,
        },
      });
      return { resource: courseResourceOf(row), courseVersion: version };
    });
  }

  /**
   * Adds a file as the last of a live celse's own resources (MDRS-287), as
   * `addCourseResourceFile` does for the course's. A celse that is hidden or
   * gone answers LESSON_NOT_FOUND, and the upload's object is then removed.
   */
  async addLessonResourceFile(
    lessonId: string,
    input: {
      name: string;
      meta: string | null;
      file: IStoredFile;
      actorId: string;
    }
  ): Promise<{ resource: ILessonResource; courseVersion: number }> {
    return this.db.transaction(async (tx) => {
      const courseId = await this.findLiveLessonCourseId(tx, lessonId);
      const { version } = await this.bumpVersion(tx, courseId, undefined);
      const [last] = await tx
        .select({ at: max(lessonResources.orderIndex) })
        .from(lessonResources)
        .where(eq(lessonResources.lessonId, lessonId));
      const [row] = await tx
        .insert(lessonResources)
        .values({
          lessonId,
          name: input.name,
          meta: input.meta,
          ...input.file,
          orderIndex: (last?.at ?? -1) + 1,
        })
        .returning();
      await claimUpload(tx, input.file.storageKey);
      await tx.insert(auditLog).values({
        actorId: input.actorId,
        action: "resource.file_upload",
        entity: "resource",
        entityId: row.id,
        details: {
          courseId,
          lessonId,
          name: row.name,
          fileName: input.file.fileName,
          contentType: input.file.contentType,
          sizeBytes: input.file.sizeBytes,
        },
      });
      return { resource: lessonResourceOf(row), courseVersion: version };
    });
  }

  /** The stored file of one of the course's resources, or null for none or a link (MDRS-287). */
  async findCourseResourceFile(
    courseId: string,
    resourceId: string
  ): Promise<IStoredFile | null> {
    const [row] = await this.db
      .select()
      .from(courseResources)
      .where(
        and(
          eq(courseResources.id, resourceId),
          eq(courseResources.courseId, courseId)
        )
      )
      .limit(1);
    return row ? storedFileOf(row) : null;
  }

  /** The stored file of one of a celse's own resources, or null for none or a link (MDRS-287). */
  async findLessonResourceFile(
    lessonId: string,
    resourceId: string
  ): Promise<IStoredFile | null> {
    const [row] = await this.db
      .select()
      .from(lessonResources)
      .where(
        and(
          eq(lessonResources.id, resourceId),
          eq(lessonResources.lessonId, lessonId)
        )
      )
      .limit(1);
    return row ? storedFileOf(row) : null;
  }

  /** The müderris half of a whole-course save, inside its transaction. */
  private async replaceMuderris(
    tx: Tx,
    courseId: string,
    muderris: ICreateMuderris[],
    actorId: string
  ): Promise<void> {
    const existingMuderris = await tx
      .select({
        id: courseMuderris.id,
        userId: courseMuderris.userId,
        unvan: courseMuderris.unvan,
      })
      .from(courseMuderris)
      .where(eq(courseMuderris.courseId, courseId));
    // A hoca who stays keeps the unvan of this course even when the payload
    // re-sends their row without its id, which inserts it afresh.
    const unvanOf = new Map(
      existingMuderris.flatMap((e) =>
        e.userId ? [[e.userId.toLowerCase(), e.unvan] as const] : []
      )
    );
    // Ids are compared lowercased, the way `muderrisListChanged` compares
    // them before the check on the müderris list. Postgres returns uuids in
    // lowercase and `@IsUUID()` accepts uppercase, so an exact match here
    // would delete and re-insert a row the check called unchanged — with
    // every field the payload left out, `userId` included, reset.
    const muderrisKeep = new Set(
      muderris
        .map((m) => m.id?.toLowerCase())
        .filter((x): x is string => Boolean(x))
    );
    const muderrisToDelete = existingMuderris
      .filter((e) => !muderrisKeep.has(e.id))
      .map((e) => e.id);
    if (muderrisToDelete.length) {
      await tx
        .delete(courseMuderris)
        .where(inArray(courseMuderris.id, muderrisToDelete));
    }
    const existingById = new Map(existingMuderris.map((e) => [e.id, e]));
    for (const [i, m] of muderris.entries()) {
      const values = {
        courseId,
        userId: m.userId,
        name: m.name,
        title: m.title,
        bio: m.bio,
        avatarHue: m.avatarHue,
        orderIndex: i,
      };
      const carried = (m.userId && unvanOf.get(m.userId.toLowerCase())) || null;
      const muderrisId = m.id?.toLowerCase();
      const stored = muderrisId ? existingById.get(muderrisId) : undefined;
      if (muderrisId && stored) {
        // A row handed to another account does not hand on its unvan.
        const rebound =
          m.userId !== undefined &&
          (m.userId?.toLowerCase() ?? null) !==
            (stored.userId?.toLowerCase() ?? null);
        await tx
          .update(courseMuderris)
          .set(rebound ? { ...values, unvan: carried } : values)
          .where(eq(courseMuderris.id, muderrisId));
      } else {
        await tx.insert(courseMuderris).values({ ...values, unvan: carried });
      }
    }
    // Whoever was listed already keeps the seat they have, none if it lapsed
    // or was revoked: saving the syllabus seats nobody again, in the saver's
    // name and with no end (MDRS-135). A seat this save gives or takes is on
    // the record.
    const listedBefore = existingMuderris.flatMap((e) =>
      e.userId ? [e.userId] : []
    );
    const seats = await syncMuderrisAssignments(tx, courseId, actorId, {
      listedBefore,
    });
    if (seats.seated.length > 0 || seats.revoked.length > 0) {
      await tx.insert(auditLog).values({
        actorId,
        action: "course.muderris_update",
        entity: "course",
        entityId: courseId,
        details: {
          via: "course.replace",
          seated: seats.seated,
          revoked: seats.revoked,
        },
      });
    }
  }

  async findLessonCourseId(lessonId: string): Promise<string | null> {
    const rows = await this.db
      .select({ courseId: courseWeeks.courseId })
      .from(lessons)
      .innerJoin(courseWeeks, eq(lessons.weekId, courseWeeks.id))
      .where(eq(lessons.id, lessonId))
      .limit(1);
    return rows[0]?.courseId ?? null;
  }

  async createLesson(
    courseId: string,
    weekId: string,
    data: ICreateLesson
  ): Promise<ILessonMutation> {
    return this.db.transaction(async (tx) => {
      const course = await this.bumpVersion(tx, courseId, undefined);
      await this.assertLiveWeek(tx, courseId, weekId);
      const [row] = await tx
        .insert(lessons)
        .values({
          weekId,
          title: data.title,
          type: data.type,
          durationMinutes: data.durationMinutes,
          duration: legacyDuration(data.durationMinutes),
          kaynak: data.kaynak,
          scheduledAt: data.scheduledAt,
          meetingUrl: data.meetingUrl,
          agenda: data.agenda,
          isPreview: data.isPreview ?? false,
          inPersonOverride: data.inPersonOverride,
          orderIndex: await this.nextOrderIndex(tx, weekId),
        })
        .returning();
      if (data.resources?.length) {
        await this.writeLessonResources(tx, row.id, data.resources, {
          courseId,
          actorId: null,
        });
      }
      return this.toLessonMutation(
        row,
        course,
        await this.lessonResourcesOf(tx, row.id)
      );
    });
  }

  async cancelLesson(
    lessonId: string,
    expectedVersion: number,
    reason: string | null,
    actorId: string,
    replacementLessonId: string | null = null
  ): Promise<ILessonMutation> {
    return this.db.transaction(async (tx) => {
      const courseId = await this.findLiveLessonCourseId(tx, lessonId);
      const course = await this.bumpVersion(tx, courseId, expectedVersion);
      if (replacementLessonId !== null) {
        // A session that is cancelled already is answered as that, whatever
        // make-up the request names.
        const [held] = await tx
          .select({ cancelledAt: lessons.cancelledAt })
          .from(lessons)
          .where(eq(lessons.id, lessonId))
          .limit(1);
        if (held?.cancelledAt) throw new LessonAlreadyCancelledError(lessonId);
        await this.assertMayMakeUp(tx, courseId, lessonId, replacementLessonId);
      }
      const now = new Date();
      const [row] = await tx
        .update(lessons)
        .set({
          cancelledAt: now,
          cancelReason: reason,
          replacementLessonId,
          updatedAt: now,
        })
        .where(and(eq(lessons.id, lessonId), isNull(lessons.cancelledAt)))
        .returning();
      if (!row) throw new LessonAlreadyCancelledError(lessonId);
      await tx.insert(auditLog).values({
        actorId,
        action: "lesson.cancel",
        entity: "lesson",
        entityId: lessonId,
        details: { courseId, reason, replacementLessonId },
      });
      return this.toLessonMutation(
        row,
        course,
        await this.lessonResourcesOf(tx, lessonId)
      );
    });
  }

  /**
   * Whether `replacementLessonId` may make up for the session being cancelled:
   * a live session of the same course, not that session itself, still
   * standing, and not already the make-up of another one. It runs under the
   * course row's lock, so two cancellations cannot claim the same make-up.
   */
  private async assertMayMakeUp(
    tx: Tx,
    courseId: string,
    lessonId: string,
    replacementLessonId: string
  ): Promise<void> {
    if (replacementLessonId === lessonId) {
      throw new LessonReplacementInvalidError(
        lessonId,
        replacementLessonId,
        "A session cannot make up for itself"
      );
    }
    const [candidate] = await tx
      .select({ type: lessons.type, cancelledAt: lessons.cancelledAt })
      .from(lessons)
      .innerJoin(courseWeeks, eq(lessons.weekId, courseWeeks.id))
      .where(
        and(
          eq(lessons.id, replacementLessonId),
          eq(courseWeeks.courseId, courseId),
          isNull(lessons.archivedAt)
        )
      )
      .limit(1);
    if (!candidate || candidate.type !== LessonType.LIVE) {
      throw new LessonReplacementInvalidError(
        lessonId,
        replacementLessonId,
        "The make-up must be a live session of the same course"
      );
    }
    if (candidate.cancelledAt) {
      throw new LessonReplacementInvalidError(
        lessonId,
        replacementLessonId,
        "A cancelled session cannot be a make-up"
      );
    }
    const [taken] = await tx
      .select({ id: lessons.id })
      .from(lessons)
      .where(eq(lessons.replacementLessonId, replacementLessonId))
      .limit(1);
    if (taken) {
      throw new LessonReplacementTakenError(replacementLessonId, taken.id);
    }
  }

  async setMuderris(
    courseId: string,
    expectedVersion: number,
    list: { userId: string; name: string; title?: string }[],
    imamUserId: string,
    actorId: string
  ): Promise<{ muderris: IMuderris[]; courseVersion: number }> {
    return this.db.transaction(async (tx) => {
      const { version: courseVersion } = await this.bumpVersion(
        tx,
        courseId,
        expectedVersion
      );
      const existing = await tx
        .select()
        .from(courseMuderris)
        .where(eq(courseMuderris.courseId, courseId));
      const keep = new Set(list.map((m) => m.userId.toLowerCase()));
      const dropped = existing.filter(
        (e) => e.userId === null || !keep.has(e.userId.toLowerCase())
      );
      if (dropped.length) {
        await tx.delete(courseMuderris).where(
          inArray(
            courseMuderris.id,
            dropped.map((d) => d.id)
          )
        );
      }
      for (const [i, m] of list.entries()) {
        const row = existing.find(
          (e) => e.userId?.toLowerCase() === m.userId.toLowerCase()
        );
        if (row) {
          await tx
            .update(courseMuderris)
            .set({ orderIndex: i })
            .where(eq(courseMuderris.id, row.id));
        } else {
          await tx.insert(courseMuderris).values({
            courseId,
            userId: m.userId,
            name: m.name,
            title: m.title ?? null,
            orderIndex: i,
          });
        }
      }
      await syncMuderrisAssignments(tx, courseId, actorId);
      const seat = holdsIn(ASSIGNED_ROLES.MUDERRIS, courseId);
      await tx
        .update(roleAssignments)
        .set({ isImam: false })
        .where(and(seat, eq(roleAssignments.isImam, true)));
      await tx
        .update(roleAssignments)
        .set({ isImam: true })
        .where(and(seat, eq(roleAssignments.userId, imamUserId)));
      await tx.insert(auditLog).values({
        actorId,
        action: "course.muderris_update",
        entity: "course",
        entityId: courseId,
        details: {
          before: existing.map((e) => e.userId),
          after: list.map((m) => m.userId),
          imamUserId,
        },
      });
      const rows = await tx
        .select()
        .from(courseMuderris)
        .where(eq(courseMuderris.courseId, courseId))
        .orderBy(courseMuderris.orderIndex, courseMuderris.id);
      return {
        muderris: rows.map((r) => ({
          ...r,
          isImam:
            r.userId !== null &&
            r.userId.toLowerCase() === imamUserId.toLowerCase(),
        })),
        courseVersion,
      };
    });
  }

  async setMuderrisUnvan(
    courseId: string,
    userId: string,
    unvan: HocaUnvan | null,
    actorId: string
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: courseMuderris.id, unvan: courseMuderris.unvan })
        .from(courseMuderris)
        .where(
          and(
            eq(courseMuderris.courseId, courseId),
            eq(courseMuderris.userId, userId.toLowerCase())
          )
        )
        .limit(1)
        .for("update");
      if (!row) return false;
      // The same unvan again writes nothing, and leaves no audit row.
      if (row.unvan === unvan) return true;
      await tx
        .update(courseMuderris)
        .set({ unvan })
        .where(eq(courseMuderris.id, row.id));
      await tx.insert(auditLog).values({
        actorId,
        action: "course.muderris_unvan_update",
        entity: "course",
        entityId: courseId,
        details: { userId: userId.toLowerCase(), from: row.unvan, to: unvan },
      });
      return true;
    });
  }

  async updateLesson(
    lessonId: string,
    expectedVersion: number,
    data: IUpdateLesson,
    actorId: string | null = null
  ): Promise<ILessonMutation> {
    return this.db.transaction(async (tx) => {
      const courseId = await this.findLiveLessonCourseId(tx, lessonId);
      // Every write that could archive or move this lesson bumps the version
      // under the same row lock, so once this succeeds the lesson read above
      // is still live and still in `courseId`.
      const course = await this.bumpVersion(tx, courseId, expectedVersion);
      const { weekId, orderIndex, resources, ...fields } = data;
      const set: Partial<typeof lessons.$inferInsert> = {
        ...fields,
        updatedAt: new Date(),
      };
      if (fields.durationMinutes !== undefined) {
        set.duration = legacyDuration(fields.durationMinutes);
      }
      const [current] = await tx
        .select({ weekId: lessons.weekId, scheduledAt: lessons.scheduledAt })
        .from(lessons)
        .where(eq(lessons.id, lessonId));
      if (weekId !== undefined && weekId !== current.weekId) {
        // A move is an UPDATE of weekId — never a delete plus insert — so the
        // lesson keeps its id and everything that points at it.
        await this.assertLiveWeek(tx, courseId, weekId);
        set.weekId = weekId;
        set.orderIndex = orderIndex ?? (await this.nextOrderIndex(tx, weekId));
      } else if (orderIndex !== undefined) {
        set.orderIndex = orderIndex;
      }
      const [row] = await tx
        .update(lessons)
        .set(set)
        .where(eq(lessons.id, lessonId))
        .returning();
      // A moved exam is reminded again a day before its new start (MDRS-248);
      // the same start sent again is no move, and reminds no one twice.
      if (
        fields.scheduledAt !== undefined &&
        fields.scheduledAt.getTime() !== current.scheduledAt?.getTime()
      ) {
        await tx
          .update(lessonExams)
          .set({ remindedAt: null, updatedAt: set.updatedAt })
          .where(eq(lessonExams.lessonId, lessonId));
      }
      // Left out, the session's resources stay as they are (MDRS-286).
      if (resources != null) {
        await this.writeLessonResources(tx, lessonId, resources, {
          courseId,
          actorId,
        });
      }
      return this.toLessonMutation(
        row,
        course,
        await this.lessonResourcesOf(tx, lessonId)
      );
    });
  }

  async archiveLesson(
    lessonId: string,
    actorId: string | null = null,
    level?: HideLevel
  ): Promise<ILessonMutation> {
    return this.db.transaction(async (tx) => {
      const courseId = await this.findLiveLessonCourseId(tx, lessonId);
      const course = await this.bumpVersion(tx, courseId, undefined);
      const now = new Date();
      const [row] = await tx
        .update(lessons)
        .set({
          archivedAt: now,
          archivedBy: actorId,
          archivedLevel: level ?? null,
          updatedAt: now,
        })
        .where(and(eq(lessons.id, lessonId), isNull(lessons.archivedAt)))
        .returning();
      // Archived by a concurrent request between the read and the lock.
      if (!row) throw new LessonNotFoundError(lessonId);
      if (actorId !== null) {
        await recordHide(tx, {
          actorId,
          verb: "hide",
          entity: "session",
          entityId: lessonId,
          title: row.title,
          level: level ?? SCOPE_TYPES.COURSE,
          courseId,
          weekId: row.weekId,
          ...(await courseParents(tx, courseId)),
        });
      }
      return this.toLessonMutation(
        row,
        course,
        await this.lessonResourcesOf(tx, lessonId)
      );
    });
  }

  /**
   * Hides a week with its live sessions (MDRS-143), all at one instant: a
   * restore of the week brings back exactly the sessions hidden with it, never
   * one hidden on its own earlier. Takes the course row's lock first, like
   * every syllabus write, so an editor holding the old `version` is refused
   * (409) rather than saving the week back.
   */
  async archiveWeek(
    courseId: string,
    weekId: string,
    actorId: string,
    level: HideLevel
  ): Promise<IWeekHide> {
    return this.db.transaction(async (tx) => {
      const { version: courseVersion } = await this.bumpVersion(
        tx,
        courseId,
        undefined
      );
      const [week] = await tx
        .select({ title: courseWeeks.title })
        .from(courseWeeks)
        .where(
          and(
            eq(courseWeeks.id, weekId),
            eq(courseWeeks.courseId, courseId),
            isNull(courseWeeks.archivedAt)
          )
        )
        .limit(1);
      if (!week) throw new WeekNotFoundError(weekId, courseId);
      const now = new Date();
      const stamp = {
        archivedAt: now,
        archivedBy: actorId,
        archivedLevel: level,
        updatedAt: now,
      };
      const sessions = await tx
        .update(lessons)
        .set(stamp)
        .where(and(eq(lessons.weekId, weekId), isNull(lessons.archivedAt)))
        .returning({ id: lessons.id });
      await tx.update(courseWeeks).set(stamp).where(eq(courseWeeks.id, weekId));
      await recordHide(tx, {
        actorId,
        verb: "hide",
        entity: "week",
        entityId: weekId,
        title: week.title,
        level,
        courseId,
        ...(await courseParents(tx, courseId)),
        extra: { sessions: sessions.length },
      });
      return { id: weekId, courseVersion, hiddenSessions: sessions.length };
    });
  }

  async findTimeZone(courseId: string): Promise<string | null> {
    const rows = await this.db
      .select({ timeZone: courses.timeZone })
      .from(courses)
      .where(eq(courses.id, courseId))
      .limit(1);
    return rows[0]?.timeZone ?? null;
  }

  /**
   * The weeks that already hold dated sessions, each with its earliest
   * session's date in the course's zone (nizam/55). Shared by the preview and
   * the write so both number a session the same way.
   */
  async datedWeeks(
    courseId: string,
    timeZone: string,
    executor?: Pick<DatabaseService["db"], "select">
  ): Promise<IDatedWeek[]> {
    const dated = await (executor ?? this.db)
      .select({
        weekNumber: courseWeeks.weekNumber,
        scheduledAt: lessons.scheduledAt,
      })
      .from(lessons)
      .innerJoin(courseWeeks, eq(courseWeeks.id, lessons.weekId))
      .where(
        and(
          eq(courseWeeks.courseId, courseId),
          isNull(courseWeeks.archivedAt),
          isNull(lessons.archivedAt),
          isNull(lessons.cancelledAt),
          isNotNull(lessons.scheduledAt)
        )
      );
    const firstDay = new Map<number, string>();
    for (const row of dated) {
      const day = localDateOf(row.scheduledAt as Date, timeZone);
      const held = firstDay.get(row.weekNumber);
      if (held === undefined || day < held) firstDay.set(row.weekNumber, day);
    }
    return [...firstDay].map(([weekNumber, from]) => ({ weekNumber, from }));
  }

  /**
   * A weekly pattern's sessions (MDRS-109), through the same session-level
   * path as `createLesson`: one transaction that bumps the course version
   * first, so a whole-course PUT loaded before it is refused rather than
   * archiving what it added. Each session goes into the live week with its
   * `weekNumber`; a missing week is created as "Hafta N" after the last one.
   */
  async createSessionBatch(
    courseId: string,
    batch: ICreateSessionBatch
  ): Promise<ISessionBatchResult> {
    return this.db.transaction(async (tx) => {
      const stamp = await this.bumpVersion(tx, courseId, undefined);
      const [course] = await tx
        .select({ timeZone: courses.timeZone })
        .from(courses)
        .where(eq(courses.id, courseId));
      const drafted = batch.plan(course.timeZone);
      const liveWeeks = await tx
        .select({
          id: courseWeeks.id,
          weekNumber: courseWeeks.weekNumber,
          title: courseWeeks.title,
          orderIndex: courseWeeks.orderIndex,
        })
        .from(courseWeeks)
        .where(
          and(
            eq(courseWeeks.courseId, courseId),
            isNull(courseWeeks.archivedAt)
          )
        )
        .orderBy(courseWeeks.weekNumber, courseWeeks.orderIndex);

      // A session goes into the week its date falls in (nizam/55), counted
      // from the weeks that already hold dated sessions; the pattern's own
      // numbering applies only when the course has none.
      const numbers = placeInWeeks(
        drafted,
        await this.datedWeeks(courseId, course.timeZone, tx)
      );
      const planned = drafted.map((s, i) => ({
        ...s,
        weekNumber: numbers[i],
      }));

      // Two live weeks may share a number; the first in syllabus order wins.
      const byNumber = new Map<number, ISessionBatchWeek>();
      for (const w of liveWeeks) {
        if (!byNumber.has(w.weekNumber)) {
          byNumber.set(w.weekNumber, {
            id: w.id,
            weekNumber: w.weekNumber,
            title: w.title,
            created: false,
          });
        }
      }
      let lastOrder = liveWeeks.reduce((m, w) => Math.max(m, w.orderIndex), -1);
      const needed = [...new Set(planned.map((s) => s.weekNumber))].sort(
        (a, b) => a - b
      );
      const touched: ISessionBatchWeek[] = [];
      for (const weekNumber of needed) {
        let week = byNumber.get(weekNumber);
        if (!week) {
          lastOrder += 1;
          const [row] = await tx
            .insert(courseWeeks)
            .values({
              courseId,
              weekNumber,
              title: `Hafta ${weekNumber}`,
              orderIndex: lastOrder,
            })
            .returning();
          week = {
            id: row.id,
            weekNumber,
            title: row.title,
            created: true,
          };
          byNumber.set(weekNumber, week);
        }
        touched.push(week);
      }

      const nextOrder = new Map<string, number>();
      for (const week of touched) {
        // A week created above is empty; only an existing one needs a lookup.
        nextOrder.set(
          week.id,
          week.created ? 0 : await this.nextOrderIndex(tx, week.id)
        );
      }
      const sessions = [...planned].sort(
        (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime()
      );
      const values = sessions.map((s, i) => {
        const weekId = (byNumber.get(s.weekNumber) as ISessionBatchWeek).id;
        const orderIndex = nextOrder.get(weekId) as number;
        nextOrder.set(weekId, orderIndex + 1);
        return {
          weekId,
          title: batch.title,
          type: LessonType.LIVE,
          durationMinutes: batch.durationMinutes,
          duration: legacyDuration(batch.durationMinutes),
          scheduledAt: s.scheduledAt,
          // Links change every week (MDRS-109): only the first gets one.
          meetingUrl: i === 0 ? batch.meetingUrl : undefined,
          isPreview: false,
          // No in-person mark of its own (MDRS-283): a planned session
          // follows the course's, as it stands now and after any change. An
          // exam (MDRS-248) is where it says: in person at its place, else
          // online.
          inPersonOverride: batch.exam ? Boolean(batch.exam.location) : null,
          orderIndex,
        };
      });
      const rows = await tx.insert(lessons).values(values).returning();
      if (batch.exam) {
        await tx.insert(lessonExams).values(
          rows.map((row) => ({
            lessonId: row.id,
            format: batch.exam?.format ?? ExamFormat.WRITTEN,
            maxScore: batch.exam?.maxScore ?? EXAM_DEFAULT_MAX_SCORE,
            topics: batch.exam?.topics ?? null,
            location: batch.exam?.location ?? null,
            isRetake: batch.exam?.isRetake ?? false,
          }))
        );
      }
      await batch.within?.(
        tx,
        rows.map((row) => row.id)
      );
      const weekNumberOf = new Map(touched.map((w) => [w.id, w.weekNumber]));
      return {
        courseVersion: stamp.version,
        weeks: touched,
        lessons: rows
          .map((row) => {
            // A planned session has no resources of its own yet (MDRS-286).
            const { courseVersion: _version, ...lesson } =
              this.toLessonMutation(row, stamp, []);
            return {
              ...lesson,
              weekNumber: weekNumberOf.get(row.weekId) as number,
            };
          })
          .sort(
            (a, b) =>
              (a.scheduledAt?.getTime() ?? 0) - (b.scheduledAt?.getTime() ?? 0)
          ),
      };
    });
  }

  /**
   * Deletes the celse a published online exam made (MDRS-299), when the team
   * takes it back before it opens: `within` puts the exam back to a draft
   * first, under the course row's lock, then the celse goes with whatever
   * hangs off it.
   */
  async deleteExamSession(
    lessonId: string,
    actorId: string,
    within: (tx: Tx) => Promise<void>
  ): Promise<{ courseVersion: number }> {
    return this.db.transaction(async (tx) => {
      const courseId = await this.findLiveLessonCourseId(tx, lessonId);
      const course = await this.bumpVersion(tx, courseId, undefined);
      await within(tx);
      await deleteSession(tx, lessonId, "lesson.purge");
      await tx.insert(auditLog).values({
        actorId,
        action: "lesson.delete",
        entity: "lesson",
        entityId: lessonId,
        details: { courseId, via: "online_exam.unpublish" },
      });
      return { courseVersion: course.version };
    });
  }

  /** The online exam a celse was planned for (MDRS-299); null for any other celse. */
  async findOnlineExamOfLesson(lessonId: string): Promise<string | null> {
    const [exam] = await this.db
      .select({ id: onlineExams.id })
      .from(onlineExams)
      .where(eq(onlineExams.lessonId, lessonId))
      .limit(1);
    return exam?.id ?? null;
  }

  async findKoskId(id: string): Promise<string | null> {
    const rows = await this.db
      .select({ koskId: courses.koskId })
      .from(courses)
      .where(eq(courses.id, id))
      .limit(1);
    return rows[0]?.koskId ?? null;
  }

  async forcesApproval(id: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: courses.id })
      .from(courses)
      .innerJoin(
        madrasahSettings,
        eq(madrasahSettings.madrasahId, courses.madrasahId)
      )
      .where(
        and(eq(courses.id, id), eq(madrasahSettings.policyAlwaysApproval, true))
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * What decides whether a caller with no token may see the course
   * (MDRS-122): its status, whether it is hidden, and whether it or its köşk
   * is unlisted (MDRS-248). One row, one join; null when the course is not
   * there.
   */
  async findPublicVisibility(id: string): Promise<{
    status: CourseStatus;
    archived: boolean;
    unlisted: boolean;
    koskIsPrivate: boolean;
    koskHidden: boolean;
  } | null> {
    const rows = await this.db
      .select({
        status: courses.status,
        archivedAt: courses.archivedAt,
        isUnlisted: courses.isUnlisted,
        koskIsPrivate: kosks.isPrivate,
        koskArchivedAt: kosks.archivedAt,
      })
      .from(courses)
      .innerJoin(kosks, eq(kosks.id, courses.koskId))
      .where(eq(courses.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      status: row.status,
      archived: row.archivedAt !== null,
      unlisted: row.isUnlisted,
      koskIsPrivate: row.koskIsPrivate,
      koskHidden: row.koskArchivedAt !== null,
    };
  }

  async update(id: string, updates: IUpdateCourse): Promise<ICourse | null> {
    return this.db
      .update(courses)
      .set({
        ...updates,
        version: sql`${courses.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(courses.id, id))
      .returning()
      .then((result) => result[0] || null);
  }

  /**
   * Hides the course (MDRS-124): stamps `archived_at`/`archived_by` and bumps
   * the version, so an editor still holding the old one cannot save over the
   * hide unawares. Hiding a hidden course changes nothing — not the first
   * stamp, not the version — and says so ("already-hidden").
   */
  /** Hides the course at `level`, with its `course.hide` row in the same transaction. */
  async archive(
    id: string,
    userId: string,
    level: HideLevel
  ): Promise<"archived" | "already-hidden" | "not-found"> {
    const outcome = await this.db.transaction(async (tx) => {
      const now = new Date();
      const [row] = await tx
        .update(courses)
        .set({
          archivedAt: now,
          archivedBy: userId,
          archivedLevel: level,
          version: sql`${courses.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(courses.id, id), isNull(courses.archivedAt)))
        .returning({ id: courses.id, title: courses.title });
      if (!row) return null;
      await tx.insert(auditLog).values({
        actorId: userId,
        action: "course.hide",
        entity: "course",
        entityId: id,
        details: { title: row.title, level },
      });
      return "archived" as const;
    });
    if (outcome) return outcome;
    return (await this.findCourseRow(id)) ? "already-hidden" : "not-found";
  }

  /** Whether the course's medrese says its recordings are never public (nazir/04). */
  async medresePolicyKeepsRecordings(courseId: string): Promise<boolean> {
    const [row] = await this.databaseService.db
      .select({ on: madrasahSettings.policyNoPublicRecordings })
      .from(courses)
      .innerJoin(
        madrasahSettings,
        eq(madrasahSettings.madrasahId, courses.madrasahId)
      )
      .where(eq(courses.id, courseId))
      .limit(1);
    return row?.on ?? false;
  }

  /**
   * Brings a hidden course back for a restorer acting at `restorer`, deciding
   * the kademe and the hidden parent under the row lock (`restoreCourseIn`),
   * with its `course.restore` row in the same transaction.
   */
  async restore(
    id: string,
    restorer: HideLevel,
    actorId: string
  ): Promise<CourseRestoreOutcome> {
    return this.db.transaction(async (tx) => {
      const outcome = await restoreCourseIn(tx, id, restorer);
      if (outcome.status === "restored") {
        await tx.insert(auditLog).values({
          actorId,
          action: "course.restore",
          entity: "course",
          entityId: id,
          details: { title: outcome.title, level: restorer },
        });
      }
      return outcome;
    });
  }

  async findHideState(id: string) {
    const [row] = await this.db
      .select({ koskArchivedAt: kosks.archivedAt })
      .from(courses)
      .innerJoin(kosks, eq(kosks.id, courses.koskId))
      .where(eq(courses.id, id))
      .limit(1);
    return row ?? null;
  }

  async findPassiveScope(id: string): Promise<ScopeRef | null> {
    return (await passiveScopesOf(this.db, [id])).get(id) ?? null;
  }

  private async findCourseRow(id: string): Promise<ICourse | null> {
    const [row] = await this.db
      .select()
      .from(courses)
      .where(eq(courses.id, id))
      .limit(1);
    return row ?? null;
  }

  /**
   * SYSTEM_ADMIN's real delete (MDRS-124): the course and every row under it,
   * children first, plus one `audit_log` entry naming what went — all in one
   * transaction. Null when there is no such course.
   */
  async purge(id: string, actorId: string): Promise<IPurgeCounts | null> {
    return this.db.transaction(async (tx) => {
      // FOR UPDATE: a concurrent syllabus write takes the same row lock
      // (`bumpVersion`), so nothing can add a child between the reads below
      // and the delete.
      const [course] = await tx
        .select({ title: courses.title, koskId: courses.koskId })
        .from(courses)
        .where(eq(courses.id, id))
        .for("update");
      if (!course) return null;

      const removed = await purgeCourses(tx, [id]);
      await recordDeletion(tx, {
        actorId,
        entity: "course",
        entityId: id,
        details: { title: course.title, koskId: course.koskId, removed },
      });
      return removed;
    });
  }

  async enroll(
    userId: string,
    courseId: string,
    options: IEnrollOptions = {}
  ): Promise<IEnrollment> {
    const [enrollment] = await this.db
      .insert(enrollments)
      .values({
        userId,
        courseId,
        status: options.status,
        studentName: options.studentName,
        studentEmail: options.studentEmail,
      })
      .onConflictDoNothing()
      .returning();

    if (enrollment) return enrollment;

    // Already enrolled — return the existing row.
    return (await this.findEnrollment(userId, courseId)) as IEnrollment;
  }

  async findPendingByKosk(koskId: string): Promise<IPendingEnrollment[]> {
    const rows = await this.db
      .select({
        userId: enrollments.userId,
        courseId: enrollments.courseId,
        studentName: enrollments.studentName,
        studentEmail: enrollments.studentEmail,
        progress: enrollments.progress,
        status: enrollments.status,
        createdAt: enrollments.createdAt,
        updatedAt: enrollments.updatedAt,
        courseTitle: courses.title,
      })
      .from(enrollments)
      .innerJoin(courses, eq(enrollments.courseId, courses.id))
      .where(
        and(
          eq(courses.koskId, koskId),
          isNull(courses.archivedAt),
          eq(enrollments.status, EnrollmentStatus.PENDING)
        )
      )
      .orderBy(enrollments.createdAt);
    return rows;
  }

  /**
   * The counts behind the nazır portal's course menu (MDRS-183). A session is
   * counted when it is live, still ahead, not cancelled, belongs to a week and
   * a lesson nobody hid, and nobody can attend it as it stands: no meeting
   * link, no live stream and not held in person (`withoutAccessSql`,
   * MDRS-283). A session already under way is not counted: a link added now
   * would come too late for it, and a finished one without a recording is
   * information, not work.
   */
  async getBadgeCounts(courseId: string): Promise<ICourseBadgeCounts> {
    const [[pending], [withoutAccess]] = await Promise.all([
      this.db
        .select({ value: sql<number>`count(*)`.mapWith(Number) })
        .from(enrollments)
        .where(
          and(
            eq(enrollments.courseId, courseId),
            eq(enrollments.status, EnrollmentStatus.PENDING)
          )
        ),
      this.db
        .select({ value: sql<number>`count(*)`.mapWith(Number) })
        .from(lessons)
        .innerJoin(courseWeeks, eq(courseWeeks.id, lessons.weekId))
        .innerJoin(courses, eq(courses.id, courseWeeks.courseId))
        .where(
          and(
            eq(courseWeeks.courseId, courseId),
            isNull(courseWeeks.archivedAt),
            isNull(lessons.archivedAt),
            isNull(lessons.cancelledAt),
            eq(lessons.type, LessonType.LIVE),
            gte(lessons.scheduledAt, sql`now()`),
            withoutAccessSql({
              meetingUrl: lessons.meetingUrl,
              liveStreamUrl: lessons.liveStreamUrl,
              lessonInPerson: lessons.inPersonOverride,
              courseInPerson: courses.inPerson,
            })
          )
        ),
    ]);
    return {
      sessionsWithoutAccess: withoutAccess?.value ?? 0,
      pendingApplications: pending?.value ?? 0,
    };
  }
  /**
   * Moves an enrollment to `status`, but only while it is still in
   * `expectedStatus`, the one the caller read: null when it is not (or is
   * gone), so a concurrent removal that turned it REVOKED is not written over.
   */
  async setEnrollmentStatus(
    userId: string,
    courseId: string,
    status: EnrollmentStatus,
    expectedStatus: EnrollmentStatus
  ): Promise<IEnrollment | null> {
    return this.db
      .update(enrollments)
      .set({
        status,
        // Kept when it is already completed, so marking it again does not
        // move the date the team gave (MDRS-159).
        completedAt:
          status === EnrollmentStatus.COMPLETED
            ? sql`coalesce(${enrollments.completedAt}, now())`
            : null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(enrollments.userId, userId),
          eq(enrollments.courseId, courseId),
          eq(enrollments.status, expectedStatus)
        )
      )
      .returning()
      .then((result) => result[0] || null);
  }

  async deleteEnrollment(
    userId: string,
    courseId: string,
    onlyStatus?: EnrollmentStatus
  ): Promise<boolean> {
    const deleted = await this.db
      .delete(enrollments)
      .where(
        and(
          eq(enrollments.userId, userId),
          eq(enrollments.courseId, courseId),
          onlyStatus ? eq(enrollments.status, onlyStatus) : undefined
        )
      )
      .returning();
    return deleted.length > 0;
  }

  /**
   * The course's imam among its müderrisler (MDRS-133): the holder of the one
   * held MUDERRIS grant flagged `is_imam`, which the partial unique index
   * allows at most once per course.
   */
  async findImamUserId(courseId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ userId: roleAssignments.userId })
      .from(roleAssignments)
      .where(
        and(
          holdsIn(ASSIGNED_ROLES.MUDERRIS, courseId),
          eq(roleAssignments.isImam, true)
        )
      )
      .limit(1);
    return row?.userId ?? null;
  }

  /** True if `userId` holds MUDERRIS on the course (MDRS-134). */
  async isMuderris(courseId: string, userId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.userId, userId),
          holdsIn(ASSIGNED_ROLES.MUDERRIS, courseId)
        )
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * The courses `userId` holds MUDERRIS on (MDRS-134), by title. One row per
   * course: a person holds a role in a scope once at a time.
   */
  async findTaughtBy(userId: string): Promise<ICourseRef[]> {
    return (
      this.db
        .select({
          id: courses.id,
          title: courses.title,
          koskId: courses.koskId,
        })
        .from(roleAssignments)
        .innerJoin(courses, holdsIn(ASSIGNED_ROLES.MUDERRIS, courses.id))
        .innerJoin(kosks, eq(kosks.id, courses.koskId))
        // A hidden course is not in anyone's `GET /me` either (MDRS-124), nor
        // is a course of a hidden köşk (MDRS-143).
        .where(
          and(
            eq(roleAssignments.userId, userId),
            isNull(courses.archivedAt),
            isNull(kosks.archivedAt)
          )
        )
        .orderBy(courses.title, courses.id)
    );
  }

  async holdsRoleOnCourse(userId: string, courseId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.userId, userId),
          isHeld(),
          // The platform's roles as `scope_id is null` (the same rows, by the
          // CHECK `role_assignments_scope_id_present`) and the course's scopes
          // as one array, as `TedrisatAuthzContext.heldRoles` asks: the two
          // partial indexes on `user_id` then serve both arms instead of a
          // scan of every row ever assigned, on every audited content read.
          or(
            isNull(roleAssignments.scopeId),
            sql`${roleAssignments.scopeId} = any(array[${courseId}::uuid, (select ${courses.koskId} from ${courses} where ${courses.id} = ${courseId}), (select ${courses.madrasahId} from ${courses} where ${courses.id} = ${courseId})])`
          )
        )
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * A read of a course's content by someone who is neither its enrolled
   * talebe nor one of its müderrisler (MDRS-103) — the köşk manager, or
   * SYSTEM_ADMIN through the realm bypass. Same table as the deletions
   * (MDRS-124); `action` tells the two apart.
   */
  async recordContentRead(entry: {
    actorId: string;
    courseId: string;
    details: Record<string, unknown>;
  }): Promise<void> {
    await this.db.insert(auditLog).values({
      actorId: entry.actorId,
      action: "course.content_read",
      entity: "course",
      entityId: entry.courseId,
      details: entry.details,
    });
  }

  async recordRosterRead(entry: {
    actorId: string;
    entity: "course" | "kosk";
    entityId: string;
    details: Record<string, unknown>;
  }): Promise<void> {
    await this.db.insert(auditLog).values({
      actorId: entry.actorId,
      action: ROSTER_READ_ACTION,
      entity: entry.entity,
      entityId: entry.entityId,
      details: entry.details,
    });
  }

  /**
   * One `enrollment.bulk_add` row for a "Toplu talebe ekle" (owner,
   * 2026-10-12): who did it, in which course, the counts of each outcome and
   * the accounts it enrolled or approved.
   */
  async recordBulkEnrollment(entry: {
    actorId: string;
    courseId: string;
    details: Record<string, unknown>;
  }): Promise<void> {
    await this.db.insert(auditLog).values({
      actorId: entry.actorId,
      action: BULK_ENROLLMENT_ACTION,
      entity: "course",
      entityId: entry.courseId,
      details: entry.details,
    });
  }

  async findEnrollment(
    userId: string,
    courseId: string
  ): Promise<IEnrollment | null> {
    return this.db
      .select()
      .from(enrollments)
      .where(
        and(eq(enrollments.userId, userId), eq(enrollments.courseId, courseId))
      )
      .limit(1)
      .then((result) => result[0] || null);
  }

  /** The course's müderris rows in display order (MDRS-105). */
  async findMuderris(courseId: string): Promise<IMuderris[]> {
    const { imamKeys } = await this.madrasahsAndImamsOf([
      { id: courseId, madrasahId: null },
    ]);
    const rows = await this.db
      .select()
      .from(courseMuderris)
      .where(eq(courseMuderris.courseId, courseId))
      .orderBy(courseMuderris.orderIndex, courseMuderris.id);
    return rows.map((m) => ({
      ...m,
      isImam: m.userId !== null && imamKeys.has(`${courseId}:${m.userId}`),
    }));
  }

  /**
   * Every enrollment in the course — requests, active seats and completions
   * — for the course team's roster (MDRS-105). Requests first, then active
   * seats, then completions, each by when they joined.
   */
  async findEnrollmentsByCourse(courseId: string): Promise<IEnrollment[]> {
    return (
      this.db
        .select()
        .from(enrollments)
        .where(eq(enrollments.courseId, courseId))
        // A Postgres enum sorts in declaration order: PENDING, ENROLLED,
        // COMPLETED (migrations 0008 and 0010).
        .orderBy(enrollments.status, enrollments.createdAt, enrollments.userId)
    );
  }

  /**
   * Takes a talebe out of a course with the team's reason (MDRS-105): the
   * enrollment turns REVOKED (MDRS-161, design tedris/13) and one
   * `enrollment.remove` row lands in `audit_log`, in one transaction, so the
   * reason cannot be lost while the seat is. The row stays so the talebe's
   * page can say so; progress is kept. Not a ban — a ban is MDRS-177's.
   * Only an enrollment still in `expectedStatus` is revoked; false when there
   * was none (a concurrent leave, reject or completion got there first).
   */
  async removeEnrollment(entry: IRemoveEnrollment): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.userId, entry.userId),
            eq(enrollments.courseId, entry.courseId),
            eq(enrollments.status, entry.expectedStatus)
          )
        )
        .for("update");
      if (!before) return false;
      await tx
        .update(enrollments)
        .set({
          status: EnrollmentStatus.REVOKED,
          completedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(enrollments.userId, entry.userId),
            eq(enrollments.courseId, entry.courseId)
          )
        );
      await tx.insert(auditLog).values({
        actorId: entry.actorId,
        action: "enrollment.remove",
        entity: "course",
        entityId: entry.courseId,
        details: {
          ...entry.auditDetails,
          userId: before.userId,
          studentName: before.studentName,
          studentEmail: before.studentEmail,
          reason: entry.reason,
          status: before.status,
          progress: before.progress,
          enrolledAt: before.createdAt.toISOString(),
        },
      });
      return true;
    });
  }

  /**
   * Refuses a request that is still pending (MDRS-182): the row goes and the
   * refusal, with the reason when one was given, is written to `audit_log` in
   * the same transaction. False when there is no pending request any more (an
   * approval or a withdrawal got there first).
   */
  async rejectEnrollment(entry: IRejectEnrollment): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.userId, entry.userId),
            eq(enrollments.courseId, entry.courseId),
            eq(enrollments.status, EnrollmentStatus.PENDING)
          )
        )
        .for("update");
      if (!before) return false;
      await tx
        .delete(enrollments)
        .where(
          and(
            eq(enrollments.userId, entry.userId),
            eq(enrollments.courseId, entry.courseId)
          )
        );
      await tx.insert(auditLog).values({
        actorId: entry.actorId,
        action: "enrollment.reject",
        entity: "course",
        entityId: entry.courseId,
        details: {
          userId: before.userId,
          studentName: before.studentName,
          studentEmail: before.studentEmail,
          reason: entry.reason,
          requestedAt: before.createdAt.toISOString(),
        },
      });
      return true;
    });
  }

  /**
   * The talebe the team took out of a course, newest first (MDRS-178,
   * "Erişimi kaldırılanlar"): the `enrollment.remove` rows of the audit log.
   * Names come from the row itself when it kept them, else from `users`.
   *
   * Only those still out: a seat approved back since (by the team, or given
   * back by a partner's registration) is on the roster again, and its
   * removal stays in the audit log only. Someone taken out more than once
   * is listed once, with the latest removal.
   */
  async findRemovedEnrollments(
    courseId: string
  ): Promise<IRemovedEnrollment[]> {
    const target = alias(users, "removed_target");
    const actor = alias(users, "removed_actor");
    const rows = await this.db
      .select({
        id: auditLog.id,
        actorId: auditLog.actorId,
        details: auditLog.details,
        createdAt: auditLog.createdAt,
        targetGiven: target.givenName,
        targetFamily: target.familyName,
        targetEmail: target.email,
        actorGiven: actor.givenName,
        actorFamily: actor.familyName,
      })
      .from(auditLog)
      .innerJoin(
        enrollments,
        and(
          eq(enrollments.courseId, courseId),
          sql`${enrollments.userId}::text = ${auditLog.details}->>'userId'`,
          eq(enrollments.status, EnrollmentStatus.REVOKED)
        )
      )
      .leftJoin(
        target,
        sql`${target.id}::text = ${auditLog.details}->>'userId'`
      )
      .leftJoin(actor, eq(actor.id, auditLog.actorId))
      .where(
        and(
          eq(auditLog.action, "enrollment.remove"),
          eq(auditLog.entityId, courseId)
        )
      )
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id));
    const full = (g: string | null, f: string | null) =>
      [g, f].filter(Boolean).join(" ").trim() || null;
    const listed = new Set<string>();
    const latest = rows.filter((r) => {
      const userId = String((r.details as { userId?: unknown }).userId ?? "");
      if (listed.has(userId)) return false;
      listed.add(userId);
      return true;
    });
    return latest.map((r) => {
      const d = r.details as Record<string, unknown>;
      const text = (v: unknown) => (typeof v === "string" ? v : null);
      return {
        userId: String(d.userId ?? ""),
        name: text(d.studentName) ?? full(r.targetGiven, r.targetFamily),
        email: text(d.studentEmail) ?? r.targetEmail,
        reason: text(d.reason) ?? "",
        progress: typeof d.progress === "number" ? d.progress : 0,
        removedAt: r.createdAt,
        removedBy: {
          id: r.actorId,
          // A partner application is no row of `users`: its name is the one
          // the removal recorded.
          name: full(r.actorGiven, r.actorFamily) ?? partnerActorName(d),
        },
      };
    });
  }

  /**
   * Records progress only while the enrollment is still in `expectedStatus`,
   * the one the caller read: null when it is not (or is gone). The status is
   * never written here, so a stale write cannot turn a REVOKED seat back.
   */
  async updateProgress(
    userId: string,
    courseId: string,
    progress: number,
    expectedStatus: EnrollmentStatus
  ): Promise<IEnrollment | null> {
    return this.db
      .update(enrollments)
      .set({ progress, updatedAt: new Date() })
      .where(
        and(
          eq(enrollments.userId, userId),
          eq(enrollments.courseId, courseId),
          eq(enrollments.status, expectedStatus)
        )
      )
      .returning()
      .then((result) => result[0] || null);
  }
}
