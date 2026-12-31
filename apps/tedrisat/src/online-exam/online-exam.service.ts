import { type AuthenticatedUser, ValidationError } from "@medaris/common";
import { Injectable } from "@nestjs/common";
import { CourseService } from "../course/course.service";
import { ExamFormat } from "../course/domain/exam";
import { QuestionNoteRepository } from "../question-note/question-note.repository";
import {
  AnswerMode,
  ExamKind,
  examStatus,
  isLocked,
  LATEST_START_DEFAULT_MINUTES,
  lacksOf,
  type ModeSetting,
  type PublishProblem,
  pointsFit,
  pointsFromText,
  pointsText,
  practiceProblems,
  practiceStatus,
  publishedMinutes,
  publishProblems,
  publishTimeProblem,
  questionModeFits,
  type Scoring,
  settingFits,
  sharePoints,
  shareText,
  TOPIC_WORDS_MAX,
  toMinute,
  topicWordCount,
} from "./domain/online-exam";
import type {
  CourseTopicResponse,
  ExamPointsResponse,
  ExamQuestionResponse,
  ExamQuestionWriteResponse,
  ExamVersionResponse,
  OnlineExamDraftResponse,
  OnlineExamSummaryResponse,
} from "./dto/online-exam.dto";
import {
  ExamKindMismatchError,
  ExamLockedError,
  ExamNotPublishedError,
  ExamNotReadyError,
  ExamStaleError,
  ExamTimePassedError,
  OnlineExamNotFoundError,
  PointsOverTotalError,
  QuestionModeInvalidError,
  SeveralCorrectInvalidError,
  TopicTooLongError,
} from "./errors/online-exam.errors";
import {
  type IExamWrite,
  type IOnlineExamDraft,
  OnlineExamRepository,
} from "./online-exam.repository";
import { ZerothQuestionRepository } from "./zeroth-question.repository";

/** An online exam's celse is out of 100, as the results are (MDRS-299). */
const ONLINE_EXAM_MAX_SCORE = 100;
/** The largest Postgres `integer`, the bound of a celse's length in minutes. */
const CELSE_MINUTES_MAX = 2_147_483_647;

/**
 * Preparing a course's online multiple-choice exams (MDRS-299): the course's
 * numbered topics, each exam's draft, its questions with their options and
 * topics, and their points. A draft has no celse and no talebe sees it; the
 * routes ask `exam.prepare` on the course.
 *
 * Every write names the version the page holds and answers the new one, so
 * two people preparing one exam never overwrite each other unseen.
 */
@Injectable()
export class OnlineExamService {
  // All must stay value imports: `import type` erases them from
  // `design:paramtypes` and Nest can no longer inject them.
  constructor(
    private readonly repo: OnlineExamRepository,
    private readonly courses: CourseService,
    private readonly zeroth: ZerothQuestionRepository,
    private readonly notes: QuestionNoteRepository
  ) {}

  /** The course as the caller may write to it: a hidden or draft course they may not see is not found. */
  private async course(courseId: string, user: AuthenticatedUser) {
    await this.courses.getDetail(courseId, user);
    return courseId;
  }

  async listExams(
    courseId: string,
    user: AuthenticatedUser,
    kind: ExamKind = ExamKind.EXAM
  ): Promise<OnlineExamSummaryResponse[]> {
    await this.course(courseId, user);
    const exams = await this.repo.listExams(courseId, kind);
    const [started, unanswered] = await Promise.all([
      this.repo.startedPracticeIds(
        exams.filter((e) => e.kind === ExamKind.PRACTICE).map((e) => e.id)
      ),
      this.notes.unansweredCounts(exams.map((e) => e.id)),
    ]);
    const now = new Date();
    return exams.map((e) => ({
      id: e.id,
      kind: e.kind,
      title: e.title,
      questionCount: Number(e.questionCount),
      status:
        e.kind === ExamKind.PRACTICE
          ? practiceStatus(e.publishedAt)
          : examStatus(e, now),
      locked: isLocked(e, started.has(e.id), now),
      startsAt: e.startsAt,
      updatedAt: e.updatedAt,
      unansweredNotes: unanswered.get(e.id) ?? 0,
    }));
  }

  async createExam(
    courseId: string,
    title: string,
    user: AuthenticatedUser,
    kind: ExamKind = ExamKind.EXAM
  ): Promise<{ id: string }> {
    await this.course(courseId, user);
    return {
      id: await this.repo.createExam(courseId, title, kind, user.sub),
    };
  }

  async getDraft(
    examId: string,
    user: AuthenticatedUser
  ): Promise<OnlineExamDraftResponse> {
    const courseId = await this.courseOf(examId, user);
    const [draft, topics, hasZeroth, started, unanswered] = await Promise.all([
      this.repo.findDraft(courseId, examId),
      this.repo.listTopics(courseId),
      this.zerothOfCourse(courseId).then((q) => q !== null),
      this.repo.startedPracticeIds([examId]),
      this.notes.unansweredCounts([examId]),
    ]);
    if (!draft) throw new OnlineExamNotFoundError(examId);
    const shares = sharePoints(
      draft.questions.map((q) => ({ id: q.id, ownHundredths: q.ownPoints }))
    );
    const carried = new Map<string, number>();
    for (const q of draft.questions) {
      for (const t of q.topicIds) carried.set(t, (carried.get(t) ?? 0) + 1);
    }
    const picked = new Set(draft.topicIds);
    const pointsTotal = this.totalOf(shares);
    return {
      id: draft.id,
      courseId: draft.courseId,
      kind: draft.kind,
      title: draft.title,
      durationMinutes: draft.durationMinutes,
      instructions: draft.instructions,
      severalCorrectAnswerMode: draft.severalCorrect.answerMode,
      severalCorrectScoring: draft.severalCorrect.scoring,
      zerothQuestion: draft.zerothQuestion,
      zerothOptions: draft.zerothOptions,
      courseTopics: topics.map((t) => ({
        ...t,
        picked: picked.has(t.id),
        questionCount: carried.get(t.id) ?? 0,
      })),
      topicIds: draft.topicIds,
      questions: draft.questions.map((q, i) =>
        this.questionOf(q, i, shares.points.get(q.id), draft.kind)
      ),
      pointsTotal,
      status:
        draft.kind === ExamKind.PRACTICE
          ? practiceStatus(draft.publishedAt)
          : examStatus(draft, new Date()),
      locked: isLocked(draft, started.has(draft.id), new Date()),
      startsAt: draft.startsAt,
      latestStartAt: draft.latestStartAt,
      problems: draft.publishedAt
        ? []
        : this.problemsOf(draft, pointsTotal, hasZeroth),
      unansweredNotes: unanswered.get(draft.id) ?? 0,
      version: draft.version,
    };
  }

  /**
   * "Yayınla": the exam opens at `startsAt` (now when it is left out), and a
   * talebe may start it until `latestStartAt` (the start plus ten minutes
   * when it is left out). Its celse is planned at that start, as long as the
   * exam and the latest start together, with its exam row (MULTIPLE_CHOICE,
   * out of 100), and the exam is linked to it, all in one transaction: an
   * exam that is not ready, or that changed since the page read it, plans
   * nothing.
   */
  async publish(
    examId: string,
    input: {
      version: number;
      startsAt?: Date;
      latestStartAt?: Date;
      latestStartMinutes?: number;
    },
    user: AuthenticatedUser
  ): Promise<OnlineExamDraftResponse> {
    const w = await this.writeOf(examId, input.version, user);
    if ((await this.repo.kindOf(examId)) === ExamKind.PRACTICE) {
      return this.publishPractice(w, user);
    }
    const now = new Date();
    const startsAt = toMinute(input.startsAt ?? now);
    const latestStartAt = toMinute(
      input.latestStartAt ??
        new Date(
          startsAt.getTime() +
            (input.latestStartMinutes ?? LATEST_START_DEFAULT_MINUTES) * 60_000
        )
    );
    const timing = publishTimeProblem(startsAt, latestStartAt, now);
    if (timing) throw new ExamTimePassedError(timing);
    const draft = await this.repo.findDraft(w.courseId, examId);
    if (!draft) throw new OnlineExamNotFoundError(examId);
    if (draft.publishedAt) throw new ExamLockedError(examId);
    // The write below checks the version again under the row's lock; the
    // same version means what is checked here is what is published.
    if (draft.version !== input.version) {
      throw new ExamStaleError(examId, input.version);
    }
    const shares = sharePoints(
      draft.questions.map((q) => ({ id: q.id, ownHundredths: q.ownPoints }))
    );
    const asked = await this.zeroth.findAsked(w.courseId);
    const problems = this.problemsOf(
      draft,
      this.totalOf(shares),
      asked !== null
    );
    if (problems.length > 0) throw new ExamNotReadyError(examId, problems);
    const minutes = publishedMinutes(draft.durationMinutes);
    const spread = Math.round(
      (latestStartAt.getTime() - startsAt.getTime()) / 60_000
    );
    await this.courses.createExamSession(
      w.courseId,
      {
        title: draft.title,
        // Kept within the column: the length has no bound of its own.
        durationMinutes: Math.min(minutes + spread, CELSE_MINUTES_MAX),
        scheduledAt: startsAt,
        exam: {
          format: ExamFormat.MULTIPLE_CHOICE,
          maxScore: ONLINE_EXAM_MAX_SCORE,
        },
        within: async (tx, [lessonId]) => {
          // Read again in the transaction: the question copied is the one
          // that applies as the exam is published, the course's own or else
          // its medrese's.
          const zeroth = await this.zeroth.findAsked(w.courseId, tx);
          if (!zeroth) {
            throw new ExamNotReadyError(examId, [{ kind: "NO_ZEROTH" }]);
          }
          await this.repo.write(
            w,
            {
              action: "online_exam.publish",
              details: {
                lessonId,
                startsAt: startsAt.toISOString(),
                latestStartAt: latestStartAt.toISOString(),
              },
            },
            (t) =>
              this.repo.publish(t, examId, {
                lessonId,
                latestStartAt,
                zeroth: { text: zeroth.text, options: zeroth.options },
              }),
            { tx }
          );
        },
      },
      user.sub
    );
    return this.getDraft(examId, user);
  }

  /**
   * "Yayınla" of a çalışma seti (MDRS-248): it is open to the course's talebe
   * from now on, with no celse, no window and no zeroth question, so nothing
   * reaches a calendar or a notification. One complete question is enough;
   * the incomplete ones are not solved. Locked as a published exam is.
   */
  private async publishPractice(
    w: IExamWrite,
    user: AuthenticatedUser
  ): Promise<OnlineExamDraftResponse> {
    const draft = await this.repo.findDraft(w.courseId, w.examId);
    if (!draft) throw new OnlineExamNotFoundError(w.examId);
    if (draft.publishedAt) throw new ExamLockedError(w.examId);
    if (draft.version !== w.version) {
      throw new ExamStaleError(w.examId, w.version);
    }
    const problems = practiceProblems(draft.questions);
    if (problems.length > 0) throw new ExamNotReadyError(w.examId, problems);
    await this.repo.write(
      w,
      { action: "online_exam.publish", details: { kind: ExamKind.PRACTICE } },
      (tx) => this.repo.publishPractice(tx, w.examId)
    );
    return this.getDraft(w.examId, user);
  }

  /**
   * "Taslağa al", until the exam opens: its celse is deleted and it is a
   * draft again, with everything it had. Once it has opened it is
   * EXAM_LOCKED.
   */
  async unpublish(
    examId: string,
    version: number,
    user: AuthenticatedUser
  ): Promise<OnlineExamDraftResponse> {
    const w = await this.writeOf(examId, version, user);
    const draft = await this.repo.findDraft(w.courseId, examId);
    if (!draft) throw new OnlineExamNotFoundError(examId);
    if (draft.kind === ExamKind.PRACTICE) {
      // No celse to withdraw; refused once a talebe has started the set.
      await this.repo.write(
        w,
        {
          action: "online_exam.unpublish",
          details: { kind: ExamKind.PRACTICE },
        },
        (t) => this.repo.unpublish(t, examId),
        { of: "published" }
      );
      return this.getDraft(examId, user);
    }
    if (!draft.publishedAt || !draft.lessonId) {
      throw new ExamNotPublishedError(examId);
    }
    const lessonId = draft.lessonId;
    await this.courses.withdrawExamSession(lessonId, user.sub, async (tx) => {
      await this.repo.write(
        w,
        { action: "online_exam.unpublish", details: { lessonId } },
        (t) => this.repo.unpublish(t, examId),
        { of: "published", tx }
      );
    });
    return this.getDraft(examId, user);
  }

  /**
   * "Seti sil" (MDRS-248): a çalışma seti goes with its questions, draft or
   * published, as long as no talebe has started it and no pool attempt drew
   * from it (else EXAM_LOCKED). An exam is EXAM_KIND_MISMATCH.
   */
  async deleteExam(examId: string, user: AuthenticatedUser): Promise<void> {
    const courseId = await this.courseOf(examId, user);
    await this.repo.deletePractice(courseId, examId, user.sub);
  }

  /** What keeps the draft from being published; empty when it can be. */
  private problemsOf(
    draft: IOnlineExamDraft,
    pointsTotal: string,
    hasZeroth: boolean
  ): PublishProblem[] {
    if (draft.kind === ExamKind.PRACTICE) {
      return practiceProblems(draft.questions);
    }
    return publishProblems({
      durationMinutes: draft.durationMinutes,
      questions: draft.questions,
      pointsTotal,
      hasZeroth,
    });
  }

  /** The zeroth question the course's exams ask: its own, else its medrese's; null when there is neither. */
  private zerothOfCourse(courseId: string) {
    return this.zeroth.findAsked(courseId);
  }

  async updateExam(
    examId: string,
    input: {
      version: number;
      title?: string;
      durationMinutes?: number | null;
      instructions?: string | null;
      topicIds?: string[];
      severalCorrectAnswerMode?: AnswerMode | null;
      severalCorrectScoring?: Scoring | null;
      severalCorrectForAll?: boolean;
    },
    user: AuthenticatedUser
  ): Promise<ExamVersionResponse> {
    const {
      version: _,
      severalCorrectAnswerMode,
      severalCorrectScoring,
      ...rest
    } = input;
    // Sent together: the mode, and the scoring that goes with check boxes.
    const severalCorrect: ModeSetting | undefined =
      severalCorrectAnswerMode === undefined &&
      severalCorrectScoring === undefined
        ? undefined
        : {
            answerMode: severalCorrectAnswerMode ?? null,
            scoring: severalCorrectScoring ?? null,
          };
    // Check boxes with their scoring, radio buttons without, or none; and
    // "Hepsine uygula" only with a setting to take.
    if (severalCorrect !== undefined && !settingFits(severalCorrect)) {
      throw new SeveralCorrectInvalidError();
    }
    if (rest.severalCorrectForAll && !severalCorrect?.answerMode) {
      throw new SeveralCorrectInvalidError();
    }
    const w = await this.writeOf(examId, input.version, user);
    // A çalışma seti has no length (MDRS-248).
    if (input.durationMinutes !== undefined) {
      await this.assertKind(examId, ExamKind.EXAM);
    }
    const changes = {
      ...rest,
      ...(severalCorrect === undefined ? {} : { severalCorrect }),
    };
    const { version } = await this.repo.write(
      w,
      {
        action: "online_exam.update",
        details: { changed: Object.keys(changes) },
      },
      (tx) => this.repo.updateExam(tx, w, changes)
    );
    return { version };
  }

  async addQuestion(
    examId: string,
    expected: number,
    user: AuthenticatedUser
  ): Promise<ExamQuestionWriteResponse> {
    const w = await this.writeOf(examId, expected, user);
    const { result: questionId, version } = await this.repo.write(
      w,
      { action: "exam_question.add" },
      (tx) => this.repo.addQuestion(tx, examId)
    );
    return { question: await this.questionNow(w, questionId), version };
  }

  async saveQuestion(
    examId: string,
    questionId: string,
    input: {
      version: number;
      text: string;
      options: Array<{ text: string; correct: boolean }>;
      /** Null, or left out: no setting of its own, its exam's is taken (d-1207-76). */
      answerMode?: AnswerMode | null;
      scoring?: Scoring | null;
      topicIds: string[];
      talebeNotes?: boolean;
    },
    user: AuthenticatedUser
  ): Promise<ExamQuestionWriteResponse> {
    const own: ModeSetting = {
      answerMode: input.answerMode ?? null,
      scoring:
        input.answerMode === AnswerMode.MULTIPLE
          ? (input.scoring ?? null)
          : null,
    };
    const correct = input.options.filter((o) => o.correct).length;
    const w = await this.writeOf(examId, input.version, user);
    const { version } = await this.repo.write(
      w,
      {
        action: "exam_question.save",
        entityId: questionId,
        details: {
          options: input.options.length,
          correct,
          answerMode: own.answerMode,
          topics: input.topicIds.length,
        },
      },
      async (tx) => {
        await this.repo.lockQuestion(tx, examId, questionId);
        // Checked against the exam's setting as this write finds it, under
        // the exam's lock: with no setting of its own a question with two
        // correct options or more needs the exam's.
        const exam = await this.repo.severalCorrectIn(tx, examId);
        if (!questionModeFits(own, exam, correct)) {
          throw new QuestionModeInvalidError(correct);
        }
        await this.repo.saveQuestion(tx, w, questionId, {
          text: input.text,
          options: input.options,
          answerMode: own.answerMode,
          scoring: own.scoring,
          topicIds: input.topicIds,
          talebeNotes: input.talebeNotes,
        });
      }
    );
    return { question: await this.questionNow(w, questionId), version };
  }

  /**
   * The question's talebe notes on or off (MDRS-248, soru notları): the
   * team's icon on the question. Not a write of the exam's content, so it
   * names no version, bumps none, and is taken on a published or locked set
   * as on a draft. What the talebe wrote stays readable when it is turned
   * off; only new writes are refused.
   */
  async setTalebeNotes(
    examId: string,
    questionId: string,
    talebeNotes: boolean,
    user: AuthenticatedUser
  ): Promise<{ questionId: string; talebeNotes: boolean }> {
    const courseId = await this.courseOf(examId, user);
    await this.repo.setTalebeNotes(
      courseId,
      examId,
      questionId,
      talebeNotes,
      user.sub
    );
    return { questionId, talebeNotes };
  }

  async removeQuestion(
    examId: string,
    questionId: string,
    expected: number,
    user: AuthenticatedUser
  ): Promise<ExamVersionResponse> {
    const w = await this.writeOf(examId, expected, user);
    const { version } = await this.repo.write(
      w,
      { action: "exam_question.remove", entityId: questionId },
      async (tx) => {
        await this.repo.lockQuestion(tx, examId, questionId);
        await this.repo.removeQuestion(tx, questionId);
      }
    );
    return { version };
  }

  async setPoints(
    examId: string,
    questionId: string,
    input: { version: number; points: string | null },
    user: AuthenticatedUser
  ): Promise<ExamPointsResponse> {
    const own = input.points === null ? null : pointsFromText(input.points);
    if (input.points !== null && own === null) {
      // The DTO holds the shape; 0, 0,00 and anything above 100 come here.
      throw new ValidationError("Points are from 0.01 to 100", {
        errors: [{ property: "points", constraints: { range: "0.01..100" } }],
      });
    }
    const w = await this.writeOf(examId, input.version, user);
    // Every question of a çalışma seti weighs the same (MDRS-248).
    await this.assertKind(examId, ExamKind.EXAM);
    const { result, version } = await this.repo.write(
      w,
      {
        action: "exam_question.points",
        entityId: questionId,
        details: { points: own === null ? null : pointsText(own) },
      },
      async (tx) => {
        await this.repo.lockQuestion(tx, examId, questionId);
        const before = await this.repo.ownPointsOf(tx, examId);
        const after = before.map((q) =>
          q.id === questionId ? { ...q, ownHundredths: own } : q
        );
        const fit = pointsFit(after);
        if (!fit.fits) {
          const others = before.filter((q) => q.id !== questionId);
          const left = pointsFit(others).left;
          throw new PointsOverTotalError(pointsText(Math.max(left, 0)));
        }
        await this.repo.setOwnPoints(tx, questionId, own);
        return sharePoints(after);
      }
    );
    return {
      questions: [...result.points.entries()].map(([id, p]) => ({
        questionId: id,
        points: shareText(p),
        own: p.own,
      })),
      total: this.totalOf(result),
      version,
    };
  }

  async listTopics(
    courseId: string,
    user: AuthenticatedUser
  ): Promise<CourseTopicResponse[]> {
    await this.course(courseId, user);
    return this.repo.listTopics(courseId);
  }

  async createTopic(
    courseId: string,
    input: { name: string; number?: number },
    user: AuthenticatedUser
  ): Promise<CourseTopicResponse> {
    this.assertTopicName(input.name);
    await this.course(courseId, user);
    return this.repo.createTopic(courseId, input, user.sub);
  }

  async updateTopic(
    courseId: string,
    topicId: string,
    input: { name?: string; number?: number },
    user: AuthenticatedUser
  ): Promise<CourseTopicResponse> {
    if (input.name !== undefined) this.assertTopicName(input.name);
    await this.course(courseId, user);
    return this.repo.updateTopic(courseId, topicId, input, user.sub);
  }

  /** The exams whose pick it took off, each with its new version. */
  async removeTopic(
    courseId: string,
    topicId: string,
    user: AuthenticatedUser
  ): Promise<{ exams: Array<{ id: string; version: number }> }> {
    await this.course(courseId, user);
    return { exams: await this.repo.removeTopic(courseId, topicId, user.sub) };
  }

  private assertTopicName(name: string): void {
    const words = topicWordCount(name);
    if (words > TOPIC_WORDS_MAX) throw new TopicTooLongError(words);
  }

  /** EXAM_KIND_MISMATCH unless the exam is of the kind the route is for. */
  private async assertKind(examId: string, expected: ExamKind): Promise<void> {
    const kind = await this.repo.kindOf(examId);
    if (kind === null) throw new OnlineExamNotFoundError(examId);
    if (kind !== expected) {
      throw new ExamKindMismatchError(examId, kind, expected);
    }
  }

  private async courseOf(
    examId: string,
    user: AuthenticatedUser
  ): Promise<string> {
    const courseId = await this.repo.findExamCourseId(examId);
    if (!courseId) throw new OnlineExamNotFoundError(examId);
    return this.course(courseId, user);
  }

  private async writeOf(
    examId: string,
    version: number,
    user: AuthenticatedUser
  ): Promise<IExamWrite> {
    return {
      courseId: await this.courseOf(examId, user),
      examId,
      version,
      actorId: user.sub,
    };
  }

  /** A question as it stands after its write, with its points among the exam's. */
  private async questionNow(
    w: IExamWrite,
    questionId: string
  ): Promise<ExamQuestionResponse> {
    const draft = await this.repo.findDraft(w.courseId, w.examId);
    if (!draft) throw new OnlineExamNotFoundError(w.examId);
    const shares = sharePoints(
      draft.questions.map((q) => ({ id: q.id, ownHundredths: q.ownPoints }))
    );
    const index = draft.questions.findIndex((q) => q.id === questionId);
    return this.questionOf(
      draft.questions[index],
      index,
      shares.points.get(questionId),
      draft.kind
    );
  }

  private questionOf(
    q: IOnlineExamDraft["questions"][number],
    index: number,
    share: { numerator: number; denominator: number } | undefined,
    kind: ExamKind
  ): ExamQuestionResponse {
    const lacks = lacksOf(q, kind);
    return {
      id: q.id,
      number: index + 1,
      text: q.text,
      options: q.options,
      answerMode: q.answerMode,
      scoring: q.scoring,
      followsExam: q.followsExam,
      topicIds: q.topicIds,
      ownPoints: q.ownPoints === null ? null : pointsText(q.ownPoints),
      points: share ? shareText(share) : pointsText(0),
      complete: lacks.length === 0,
      talebeNotes: q.talebeNotes,
      lacks,
    };
  }

  /** The points of every question together, from the exact shares. */
  private totalOf(shares: ReturnType<typeof sharePoints>): string {
    if (shares.points.size === 0) return pointsText(0);
    const own = [...shares.points.values()]
      .filter((p) => p.own)
      .reduce((sum, p) => sum + p.numerator, 0);
    return pointsText(
      own + (shares.sharing > 0 ? Math.max(shares.left, 0) : 0)
    );
  }
}
