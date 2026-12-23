import { describe, expect, it } from "vitest";
import {
  AnswerMode,
  ExamKind,
  effectiveMode,
  examStatus,
  isLocked,
  lacksOf,
  modeFits,
  nextFreeTopicNumber,
  pointsFit,
  pointsFromText,
  pointsText,
  publishProblems,
  publishTimeProblem,
  questionModeFits,
  Scoring,
  settingFits,
  sharePoints,
  shareText,
  toMinute,
  topicNameKey,
  topicWordCount,
} from "../../../src/online-exam/domain/online-exam";
import { TopicInUseError } from "../../../src/online-exam/errors/online-exam.errors";

describe("online exam rules (MDRS-299)", () => {
  it("compares topic names in Turkish lower case", () => {
    expect(topicNameKey("  İcma  ")).toBe(topicNameKey("icma"));
    expect(topicNameKey("Kıyas")).not.toBe(topicNameKey("Kiyas"));
    expect(topicWordCount(" Mücmel  ve müfesser ")).toBe(3);
    expect(topicWordCount("   ")).toBe(0);
  });

  it("gives a new topic the smallest free number", () => {
    expect(nextFreeTopicNumber([])).toBe(1);
    expect(nextFreeTopicNumber([1, 2, 4])).toBe(3);
    expect(nextFreeTopicNumber([2, 3])).toBe(1);
  });

  it("says what a question lacks, in the form's order", () => {
    expect(
      lacksOf({ text: "", options: [], topicIds: [] }, ExamKind.EXAM)
    ).toEqual(["text", "option", "correct", "topic"]);
    expect(
      lacksOf(
        {
          text: "Kıyasın rükünleri kaç tanedir?",
          options: [
            { text: "Üç", correct: false },
            { text: "Dört", correct: true },
          ],
          topicIds: ["t"],
        },
        ExamKind.EXAM
      )
    ).toEqual([]);
  });

  it("asks a topic of an exam's question only, not of a çalışma seti's (MDRS-248)", () => {
    const untopiced = {
      text: "Kıyasın rükünleri kaç tanedir?",
      options: [
        { text: "Üç", correct: false },
        { text: "Dört", correct: true },
      ],
      topicIds: [],
    };
    expect(lacksOf(untopiced, ExamKind.EXAM)).toEqual(["topic"]);
    expect(lacksOf(untopiced, ExamKind.PRACTICE)).toEqual([]);
    expect(
      lacksOf({ text: "", options: [], topicIds: [] }, ExamKind.PRACTICE)
    ).toEqual(["text", "option", "correct"]);
  });

  it("locks a published exam once its celse starts, and a set once it is started (MDRS-248)", () => {
    const now = new Date("2026-11-27T10:00:00Z");
    const before = new Date("2026-11-27T09:59:00Z");
    const after = new Date("2026-11-27T10:01:00Z");
    const exam = { kind: ExamKind.EXAM, publishedAt: before };
    expect(
      isLocked({ ...exam, publishedAt: null, startsAt: null }, false, now)
    ).toBe(false);
    expect(isLocked({ ...exam, startsAt: after }, true, now)).toBe(false);
    expect(isLocked({ ...exam, startsAt: before }, false, now)).toBe(true);
    expect(isLocked({ ...exam, startsAt: now }, false, now)).toBe(true);
    const set = {
      kind: ExamKind.PRACTICE,
      publishedAt: before,
      startsAt: null,
    };
    expect(isLocked(set, false, now)).toBe(false);
    expect(isLocked(set, true, now)).toBe(true);
    expect(isLocked({ ...set, publishedAt: null }, true, now)).toBe(false);
  });

  it("fits check boxes only to two correct options and a scoring", () => {
    expect(modeFits(AnswerMode.SINGLE, null, 0)).toBe(true);
    expect(modeFits(AnswerMode.SINGLE, null, 3)).toBe(true);
    expect(modeFits(AnswerMode.SINGLE, Scoring.IN_SHARES, 2)).toBe(false);
    expect(modeFits(AnswerMode.MULTIPLE, Scoring.ALL_OR_NOTHING, 1)).toBe(
      false
    );
    expect(modeFits(AnswerMode.MULTIPLE, null, 2)).toBe(false);
    expect(modeFits(AnswerMode.MULTIPLE, Scoring.IN_SHARES, 2)).toBe(true);
    expect(modeFits(AnswerMode.MULTIPLE, Scoring.ANY_CORRECT, 2)).toBe(true);
    expect(modeFits(AnswerMode.MULTIPLE, Scoring.ANY_CORRECT, 1)).toBe(false);
    expect(modeFits(AnswerMode.SINGLE, Scoring.ANY_CORRECT, 2)).toBe(false);
  });

  // d-1207-76: nothing is filled in for the hoca, and the exam may carry one
  // setting for its questions with two correct options or more.
  const none = { answerMode: null, scoring: null };
  const inShares = {
    answerMode: AnswerMode.MULTIPLE,
    scoring: Scoring.IN_SHARES,
  };
  const radio = { answerMode: AnswerMode.SINGLE, scoring: null };

  it("fits an exam's setting: none, radio buttons, or check boxes with their scoring", () => {
    expect(settingFits(none)).toBe(true);
    expect(settingFits(radio)).toBe(true);
    expect(settingFits(inShares)).toBe(true);
    expect(
      settingFits({ answerMode: AnswerMode.MULTIPLE, scoring: null })
    ).toBe(false);
    expect(
      settingFits({ answerMode: AnswerMode.SINGLE, scoring: Scoring.IN_SHARES })
    ).toBe(false);
    expect(settingFits({ answerMode: null, scoring: Scoring.IN_SHARES })).toBe(
      false
    );
  });

  it("lets a question with two correct options go without a setting of its own only when its exam has one", () => {
    expect(questionModeFits(none, none, 1)).toBe(true);
    expect(questionModeFits(none, none, 2)).toBe(false);
    expect(questionModeFits(none, inShares, 2)).toBe(true);
    expect(questionModeFits(radio, none, 3)).toBe(true);
    expect(questionModeFits(inShares, none, 2)).toBe(true);
    expect(questionModeFits(inShares, none, 1)).toBe(false);
    expect(
      questionModeFits(
        { answerMode: null, scoring: Scoring.IN_SHARES },
        inShares,
        2
      )
    ).toBe(false);
  });

  it("answers a question by its own setting, else with two correct options by its exam's, else by radio buttons", () => {
    expect(effectiveMode(radio, inShares, 3)).toEqual(radio);
    expect(effectiveMode(inShares, radio, 2)).toEqual(inShares);
    expect(effectiveMode(none, inShares, 2)).toEqual(inShares);
    expect(effectiveMode(none, radio, 2)).toEqual(radio);
    // One correct option is radio buttons, whatever the exam says.
    expect(effectiveMode(none, inShares, 1)).toEqual(radio);
    expect(effectiveMode(none, none, 2)).toEqual(radio);
  });

  it("reads points with a comma or a point, two decimals at most", () => {
    expect(pointsFromText("12,5")).toBe(1250);
    expect(pointsFromText("12.05")).toBe(1205);
    expect(pointsFromText("100")).toBe(10_000);
    expect(pointsFromText("0")).toBeNull();
    expect(pointsFromText("100,01")).toBeNull();
    expect(pointsFromText("1,234")).toBeNull();
    expect(pointsText(1205)).toBe("12.05");
  });

  it("shares what own points leave, exactly, shown with two decimals", () => {
    const shares = sharePoints([
      { id: "a", ownHundredths: null },
      { id: "b", ownHundredths: null },
      { id: "c", ownHundredths: null },
    ]);
    expect(
      shareText(shares.points.get("a") ?? { numerator: 0, denominator: 1 })
    ).toBe("33.33");
    const mixed = sharePoints([
      { id: "a", ownHundredths: 1000 },
      { id: "b", ownHundredths: null },
    ]);
    expect(mixed.points.get("b")).toEqual({
      numerator: 9000,
      denominator: 1,
      own: false,
    });
  });

  it("refuses own points past 100, or that leave nothing to share", () => {
    expect(
      pointsFit([{ ownHundredths: 6000 }, { ownHundredths: 4000 }]).fits
    ).toBe(true);
    expect(
      pointsFit([{ ownHundredths: 6000 }, { ownHundredths: 5000 }]).fits
    ).toBe(false);
    expect(
      pointsFit([{ ownHundredths: 10_000 }, { ownHundredths: null }]).fits
    ).toBe(false);
    expect(
      pointsFit([{ ownHundredths: 9900 }, { ownHundredths: null }])
    ).toEqual({ fits: true, left: 100 });
  });

  it("publishes one question at least, each complete, out of 100, with a zeroth question", () => {
    const complete = {
      text: "Kıyasın rükünleri kaç tanedir?",
      options: [
        { text: "Üç", correct: false },
        { text: "Dört", correct: true },
      ],
      topicIds: ["t1"],
    };
    expect(
      publishProblems({
        durationMinutes: null,
        questions: [],
        pointsTotal: "0.00",
        hasZeroth: false,
      })
    ).toEqual([
      { kind: "NO_DURATION" },
      { kind: "NO_QUESTION" },
      { kind: "NO_ZEROTH" },
    ]);
    expect(
      publishProblems({
        durationMinutes: 60,
        questions: [complete, { ...complete, topicIds: [], options: [] }],
        pointsTotal: "80.00",
        hasZeroth: true,
      })
    ).toEqual([
      { kind: "QUESTION", number: 2, lacks: ["option", "correct", "topic"] },
      { kind: "POINTS", total: "80.00" },
    ]);
    expect(
      publishProblems({
        durationMinutes: 60,
        questions: [complete],
        pointsTotal: "100.00",
        hasZeroth: true,
      })
    ).toEqual([]);
  });

  it("starts this minute or later, and lets a talebe start until the latest start", () => {
    const now = new Date("2026-12-01T17:00:40Z");
    const at = (iso: string) => new Date(iso);
    expect(toMinute(now)).toEqual(at("2026-12-01T17:00:00Z"));
    expect(
      publishTimeProblem(
        at("2026-12-01T17:00:00Z"),
        at("2026-12-01T17:10:00Z"),
        now
      )
    ).toBeNull();
    expect(
      publishTimeProblem(
        at("2026-12-01T16:59:00Z"),
        at("2026-12-01T17:10:00Z"),
        now
      )
    ).toBe("START_PASSED");
    expect(
      publishTimeProblem(
        at("2026-12-01T18:00:00Z"),
        at("2026-12-01T17:59:00Z"),
        now
      )
    ).toBe("LATEST_BEFORE_START");

    const exam = {
      publishedAt: at("2026-11-30T10:00:00Z"),
      closedEarlyAt: null,
      startsAt: at("2026-12-01T17:00:00Z"),
      latestStartAt: at("2026-12-01T17:10:00Z"),
      durationMinutes: 60,
    };
    expect(
      examStatus({ ...exam, publishedAt: null, startsAt: null }, now)
    ).toBe("DRAFT");
    expect(examStatus(exam, at("2026-12-01T16:59:59Z"))).toBe("SCHEDULED");
    // The last to start, at the latest start, has the whole hour.
    expect(examStatus(exam, at("2026-12-01T18:09:59Z"))).toBe("OPEN");
    expect(examStatus(exam, at("2026-12-01T18:10:00Z"))).toBe("CLOSED");
    expect(examStatus({ ...exam, closedEarlyAt: now }, now)).toBe("CLOSED");
  });

  it("refuses to delete a topic that questions carry, naming each by its exam and number", () => {
    const error = new TopicInUseError("t1", [
      { examId: "e1", examTitle: "Ara sınav", number: 3 },
    ]);
    expect(error.code).toBe("TOPIC_IN_USE");
    expect(error.status).toBe(409);
    expect(error.context).toEqual({
      topicId: "t1",
      questions: [{ examId: "e1", examTitle: "Ara sınav", number: 3 }],
    });
  });
});
