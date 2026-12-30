import type { AuthenticatedUser } from "@medaris/common";
import { describe, expect, it, vi } from "vitest";
import type { CourseService } from "../../../src/course/course.service";
import type { DatabaseService } from "../../../src/database/database.service";
import { auditLog } from "../../../src/database/schema/audit.schema";
import {
  examAttempts,
  zerothAnswers,
} from "../../../src/database/schema/exam-attempt.schema";
import {
  examOptions,
  examQuestions,
  examQuestionTopics,
  onlineExams,
  onlineExamTopics,
  zerothOptions,
} from "../../../src/database/schema/online-exam.schema";
import { questionNotes } from "../../../src/database/schema/question-note.schema";
import { ExamKind } from "../../../src/online-exam/domain/online-exam";
import {
  ExamLockedError,
  OnlineExamNotFoundError,
} from "../../../src/online-exam/errors/online-exam.errors";
import { OnlineExamRepository } from "../../../src/online-exam/online-exam.repository";
import { OnlineExamService } from "../../../src/online-exam/online-exam.service";
import type { ZerothQuestionRepository } from "../../../src/online-exam/zeroth-question.repository";
import type { QuestionNoteRepository } from "../../../src/question-note/question-note.repository";

const user = { sub: "u-1" } as AuthenticatedUser;

const serviceOf = (
  courseId: string | null,
  deleteOnlineExam: () => Promise<void> = async () => undefined
) => {
  const repo = {
    findExamCourseId: vi.fn(async () => courseId),
    deleteOnlineExam: vi.fn(deleteOnlineExam),
  };
  const courses = { getDetail: vi.fn(async () => ({})) };
  const service = new OnlineExamService(
    repo as unknown as OnlineExamRepository,
    courses as unknown as CourseService,
    {} as ZerothQuestionRepository,
    {} as QuestionNoteRepository
  );
  return { service, repo, courses };
};

/** "Sil" (MDRS-248): the set's course is checked first, then the repository decides. */
describe("OnlineExamService.deleteExam", () => {
  it("deletes in the set's own course, as the caller", async () => {
    const { service, repo, courses } = serviceOf("c-1");
    await service.deleteExam("e-1", user);
    expect(courses.getDetail).toHaveBeenCalledWith("c-1", user);
    expect(repo.deleteOnlineExam).toHaveBeenCalledWith("c-1", "e-1", "u-1");
  });

  it("is EXAM_NOT_FOUND for an exam that is not there, and deletes nothing", async () => {
    const { service, repo } = serviceOf(null);
    await expect(service.deleteExam("e-1", user)).rejects.toBeInstanceOf(
      OnlineExamNotFoundError
    );
    expect(repo.deleteOnlineExam).not.toHaveBeenCalled();
  });

  it("passes the repository's refusal on", async () => {
    const { service } = serviceOf("c-1", async () => {
      throw new ExamLockedError("e-1");
    });
    await expect(service.deleteExam("e-1", user)).rejects.toBeInstanceOf(
      ExamLockedError
    );
  });
});

type Row = Record<string, unknown>;

/**
 * A transaction stand-in for `OnlineExamRepository.deleteOnlineExam`: `selects`
 * are the rows each table's select returns, in the order they are read; every
 * delete and insert is recorded, so a refusal can be seen to write nothing.
 */
const fakeDatabase = (selects: Map<unknown, Row[][]>) => {
  const deleted: unknown[] = [];
  const inserted: Array<{ table: unknown; values: Row }> = [];
  const rowsOf = (
    table: unknown
  ): Promise<Row[]> & {
    for: () => Promise<Row[]>;
    limit: () => Promise<Row[]>;
  } => {
    const queue = selects.get(table) ?? [];
    const rows = queue.shift() ?? [];
    const pending = Promise.resolve(rows) as Promise<Row[]> & {
      for: () => Promise<Row[]>;
      limit: () => Promise<Row[]>;
    };
    pending.for = () => pending;
    pending.limit = () => pending;
    return pending;
  };
  const tx = {
    select: () => ({
      from: (table: unknown) => ({ where: () => rowsOf(table) }),
    }),
    delete: (table: unknown) => ({
      where: async () => {
        deleted.push(table);
      },
    }),
    insert: (table: unknown) => ({
      values: async (values: Row) => {
        inserted.push({ table, values });
      },
    }),
  };
  const database = {
    db: {
      transaction: async (run: (t: typeof tx) => Promise<void>) => run(tx),
    },
  };
  return {
    database: database as unknown as DatabaseService,
    deleted,
    inserted,
  };
};

const exam = (over: Partial<Row> = {}): Row => ({
  kind: ExamKind.EXAM,
  title: "Ara sınav",
  publishedAt: null,
  ...over,
});

const DELETED_IN_ORDER = [
  questionNotes,
  examOptions,
  examQuestionTopics,
  examQuestions,
  zerothAnswers,
  zerothOptions,
  onlineExamTopics,
  onlineExams,
];

describe("OnlineExamRepository.deleteOnlineExam", () => {
  const run = (selects: Map<unknown, Row[][]>) => {
    const fake = fakeDatabase(selects);
    const repo = new OnlineExamRepository(fake.database);
    return {
      ...fake,
      call: () => repo.deleteOnlineExam("c-1", "e-1", "u-1"),
    };
  };

  it("deletes a draft exam with its children, and writes the audit row", async () => {
    const fake = run(new Map([[onlineExams, [[exam()]]]]));
    await fake.call();
    expect(fake.deleted).toEqual(DELETED_IN_ORDER);
    expect(fake.inserted).toEqual([
      {
        table: auditLog,
        values: {
          actorId: "u-1",
          action: "online_exam.delete",
          entity: "online_exam",
          entityId: "e-1",
          details: {
            courseId: "c-1",
            examId: "e-1",
            title: "Ara sınav",
            kind: "EXAM",
          },
        },
      },
    ]);
  });

  it.each([
    ["published, planned or closed", exam({ publishedAt: new Date() })],
  ])("refuses a %s exam with EXAM_LOCKED, and writes nothing", async (_, row) => {
    const fake = run(new Map([[onlineExams, [[row]]]]));
    await expect(fake.call()).rejects.toBeInstanceOf(ExamLockedError);
    expect(fake.deleted).toEqual([]);
    expect(fake.inserted).toEqual([]);
  });

  it("refuses a draft exam a talebe has a sitting of, and writes nothing", async () => {
    const fake = run(
      new Map([
        [onlineExams, [[exam()]]],
        [examAttempts, [[{ id: "a-1" }]]],
      ])
    );
    await expect(fake.call()).rejects.toBeInstanceOf(ExamLockedError);
    expect(fake.deleted).toEqual([]);
    expect(fake.inserted).toEqual([]);
  });

  it("is EXAM_NOT_FOUND for an exam that is not of the course, and deletes nothing", async () => {
    const fake = run(new Map([[onlineExams, [[]]]]));
    await expect(fake.call()).rejects.toBeInstanceOf(OnlineExamNotFoundError);
    expect(fake.deleted).toEqual([]);
  });

  it("deletes a çalışma seti as before: a draft, and a published one nobody started", async () => {
    const draft = run(
      new Map([[onlineExams, [[exam({ kind: ExamKind.PRACTICE })], []]]])
    );
    await draft.call();
    expect(draft.deleted).toEqual(DELETED_IN_ORDER);
    expect(draft.inserted).toHaveLength(1);

    const published = run(
      new Map([
        [
          onlineExams,
          [[exam({ kind: ExamKind.PRACTICE, publishedAt: new Date() })], []],
        ],
      ])
    );
    await published.call();
    expect(published.deleted).toEqual(DELETED_IN_ORDER);
  });

  it("refuses a çalışma seti a talebe started, with EXAM_LOCKED, and writes nothing", async () => {
    const fake = run(
      new Map([
        [
          onlineExams,
          [
            [exam({ kind: ExamKind.PRACTICE, publishedAt: new Date() })],
            [{ id: "e-1" }],
          ],
        ],
      ])
    );
    await expect(fake.call()).rejects.toBeInstanceOf(ExamLockedError);
    expect(fake.deleted).toEqual([]);
    expect(fake.inserted).toEqual([]);
  });
});
