// @vitest-environment happy-dom
import { resources } from "@medaris/i18n";
import type { OnlineExamDraftResponse } from "@medaris/services/tedrisat";
import { Toaster, ToastProvider } from "@medaris/ui/mds/toast";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExamWorkspace } from "~/features/online-exams/components/exam-workspace";
import { cleanup, click, pick, render, settle, type as typeInto } from "./dom";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push }),
}));

const actions = {
  addExamQuestion: vi.fn(),
  saveExamQuestion: vi.fn(),
  removeExamQuestion: vi.fn(),
  createCourseTopic: vi.fn(),
  createOnlineExam: vi.fn(),
  publishOnlineExam: vi.fn(),
  unpublishOnlineExam: vi.fn(),
};
// The talebe-notes icon and answers (MDRS-248): question-notes.spec covers them.
vi.mock("~/features/online-exams/notes-actions", () => ({
  setExamQuestionTalebeNotes: vi.fn(),
  replyQuestionNote: vi.fn(),
}));
vi.mock("~/features/online-exams/actions", () => ({
  addExamQuestion: (...a: unknown[]) => actions.addExamQuestion(...a),
  saveExamQuestion: (...a: unknown[]) => actions.saveExamQuestion(...a),
  removeExamQuestion: (...a: unknown[]) => actions.removeExamQuestion(...a),
  createCourseTopic: (...a: unknown[]) => actions.createCourseTopic(...a),
  createOnlineExam: (...a: unknown[]) => actions.createOnlineExam(...a),
  publishOnlineExam: (...a: unknown[]) => actions.publishOnlineExam(...a),
  unpublishOnlineExam: (...a: unknown[]) => actions.unpublishOnlineExam(...a),
}));

const question = {
  id: "q1",
  number: 1,
  text: "Kıyasın rükünleri kaç tanedir?",
  options: [
    { id: "o1", text: "Üç", correct: false },
    { id: "o2", text: "Dört", correct: true },
  ],
  answerMode: "SINGLE",
  scoring: null,
  topicIds: ["t3"],
  ownPoints: null,
  points: "100.00",
  complete: true,
  lacks: [],
};
const ready = {
  id: "e1",
  courseId: "c1",
  title: "Ara sınav",
  durationMinutes: 60,
  instructions: null,
  zerothQuestion: "",
  zerothOptions: [],
  courseTopics: [
    { id: "t3", number: 3, name: "Kıyas", picked: true, questionCount: 1 },
  ],
  topicIds: ["t3"],
  questions: [question],
  pointsTotal: "100.00",
  status: "DRAFT",
  startsAt: null,
  latestStartAt: null,
  problems: [],
  version: 3,
} as unknown as OnlineExamDraftResponse;
const scheduled = (startsAt: string, latestStartAt: string) =>
  ({
    ...ready,
    status: "SCHEDULED",
    startsAt,
    latestStartAt,
    version: 4,
  }) as unknown as OnlineExamDraftResponse;

const wrap = (node: React.ReactNode) => (
  <NextIntlClientProvider
    locale="tr"
    timeZone="Europe/Istanbul"
    messages={{ nazar: resources.tr.nazar }}
  >
    <ToastProvider>
      {node}
      <Toaster />
    </ToastProvider>
  </NextIntlClientProvider>
);
const page = (draft: OnlineExamDraftResponse) =>
  render(
    wrap(
      <ExamWorkspace
        courseId="c1"
        draft={draft}
        timeZone="Europe/Istanbul"
        locale="tr"
      />
    )
  );
const button = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label
  ) as HTMLButtonElement;
const dialog = () =>
  document.querySelector("[role=alertdialog]") as HTMLElement;
const minutesField = () => {
  const label = [...document.querySelectorAll("label")].find((l) =>
    l.textContent?.startsWith("Geç kalanlar kaç dakika")
  ) as HTMLLabelElement;
  return (document.getElementById(label.htmlFor) ??
    label.querySelector("input")) as HTMLInputElement;
};
const fieldsUnder = (legend: string) => {
  const set = [...document.querySelectorAll("fieldset")].find(
    (f) => f.querySelector("legend")?.textContent === legend
  ) as HTMLFieldSetElement;
  const [date, time] = [...set.querySelectorAll("input")];
  return { date, time };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T09:20:00Z"));
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("publishing an online exam (MDRS-299)", () => {
  it("schedules it at the day and time chosen, the latest start ten minutes later", async () => {
    actions.publishOnlineExam.mockImplementation(async (_id, input) => ({
      success: true,
      data: scheduled(
        input.startsAt,
        new Date(
          new Date(input.startsAt).getTime() + input.latestStartMinutes * 60_000
        ).toISOString()
      ),
    }));
    const root = await page(ready);
    const earliest = fieldsUnder("En erken başlama");
    // The next whole hour on the viewer's clock, and ten minutes after it.
    expect([earliest.date.value, earliest.time.value]).toEqual([
      "2026-11-30",
      "13:00",
    ]);
    await typeInto(earliest.date, "2026-12-02");
    await typeInto(earliest.time, "20:00");
    // Ten minutes for late starters, and the time they come to.
    expect(minutesField().value).toBe("10");
    expect(root.textContent).toContain("20:10 saatine kadar başlayabilir");

    await click(button(root, "Zamanla"));
    await settle(80);
    expect(dialog().textContent).toContain(
      "Talebeler 60 dakikalık, 1 soruluk bir sınav görecek."
    );
    await click(button(dialog(), "Zamanla"));
    await settle(80);
    expect(actions.publishOnlineExam).toHaveBeenCalledWith("e1", {
      version: 3,
      startsAt: "2026-12-02T17:00:00.000Z",
      latestStartMinutes: 10,
    });
    // The published exam, with no read of the page.
    expect(root.textContent).toContain("Zamanlandı");
    expect(root.textContent).toContain("Açılış: 2 Aralık 2026 20:00");
    expect(button(root, "Taslağa al")).toBeTruthy();
    expect(button(root, "Soru ekle")).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("publishes now with the late window counted from the press, twenty minutes when the hoca says so", async () => {
    actions.publishOnlineExam.mockImplementation(async () => ({
      success: true,
      data: scheduled("2026-11-30T09:32:00.000Z", "2026-11-30T09:52:00.000Z"),
    }));
    const root = await page(ready);
    const now = [...root.querySelectorAll("[role=radio]")].find(
      (r) =>
        document.getElementById(r.getAttribute("aria-labelledby") ?? "")
          ?.textContent === "Şimdi yayınla" ||
        r.closest("label")?.textContent?.includes("Şimdi yayınla")
    ) as HTMLElement;
    await click(now);
    await settle(20);
    await typeInto(minutesField(), "20");
    // 12:20 in Istanbul, and twenty minutes after it if published now.
    expect(root.textContent).toContain("12:40 saatine kadar");
    // The hoca reads it over for twelve minutes before pressing.
    vi.setSystemTime(new Date("2026-11-30T09:32:00Z"));
    await click(button(root, "Yayınla"));
    await settle(80);
    await click(button(dialog(), "Yayınla"));
    await settle(80);
    // No start: the server opens it at its own now and counts twenty from there.
    expect(actions.publishOnlineExam).toHaveBeenCalledWith("e1", {
      version: 3,
      latestStartMinutes: 20,
    });
  });

  it("lists what keeps it from being published, and offers no button", async () => {
    const root = await page({
      ...ready,
      questions: [
        {
          ...question,
          options: [],
          complete: false,
          lacks: ["option", "correct"],
        },
      ],
      durationMinutes: null,
      problems: [{ kind: "NO_DURATION" }, { kind: "NO_ZEROTH" }],
    } as unknown as OnlineExamDraftResponse);
    expect(root.textContent).toContain("Sınav henüz yayınlanamaz");
    expect(root.textContent).toContain(
      'Sınavın süresi girilmedi: Ayarlar\'daki "Süre (dakika)" alanına yazılır.'
    );
    expect(root.textContent).toContain("1. sorunun en az iki şıkkı olmalı.");
    expect(root.textContent).toContain(
      "1. sorunun doğru şıkkı işaretli değil."
    );
    expect(root.textContent).toContain(
      "Sıfırıncı soru yok: Sınavlar sayfasından bu ders için yazılabilir"
    );
    expect(button(root, "Zamanla")).toBeUndefined();
  });

  it("refuses a late window of no minutes, and sends nothing", async () => {
    const root = await page(ready);
    await typeInto(minutesField(), "0");
    await click(button(root, "Zamanla"));
    await settle(80);
    expect(root.textContent).toContain("1 ile 10080 arasında bir dakika yaz.");
    expect(dialog()).toBeNull();
    expect(actions.publishOnlineExam).not.toHaveBeenCalled();
  });

  it("takes a scheduled exam back to a draft, and gives the editor back", async () => {
    actions.unpublishOnlineExam.mockResolvedValue({
      success: true,
      data: { ...ready, version: 5 },
    });
    const root = await page(
      scheduled("2026-12-02T17:00:00.000Z", "2026-12-02T17:10:00.000Z")
    );
    await click(button(root, "Taslağa al"));
    await settle(80);
    await click(button(dialog(), "Taslağa al"));
    await settle(80);
    expect(actions.unpublishOnlineExam).toHaveBeenCalledWith("e1", 4);
    expect(button(root, "Soru ekle")).toBeTruthy();
  });

  it("offers no Taslağa al once the API calls the exam locked, and says why (MDRS-248)", async () => {
    const root = await page({
      ...scheduled("2026-12-02T17:00:00.000Z", "2026-12-02T17:10:00.000Z"),
      locked: true,
    } as unknown as OnlineExamDraftResponse);
    expect(root.textContent).toContain(
      "Celse başladı; sınav artık taslağa alınamaz."
    );
    expect(button(root, "Taslağa al")).toBeUndefined();
  });
  it("gives Yayınla back when the blank form opened by Cmd+Enter is cancelled (MDRS-248)", async () => {
    actions.addExamQuestion.mockResolvedValue({
      success: true,
      data: { version: 4, question: { id: "q2" } },
    });
    actions.saveExamQuestion.mockImplementation(async (_e, id, body) => ({
      success: true,
      data: {
        version: 5,
        question: {
          ...question,
          ...body,
          id,
          number: 2,
          options: body.options.map((o: object, i: number) => ({
            id: `${id}-${i}`,
            ...o,
          })),
        },
      },
    }));
    const root = await page(ready);
    const holding = "Açık soruyu kaydedin ya da vazgeçin";
    const publish = () => button(root, "Zamanla");
    expect(publish().disabled).toBe(false);
    await click(button(root, "Soru ekle"));
    const text = root.querySelector(
      'form[aria-label$=". soru"] textarea'
    ) as HTMLTextAreaElement;
    await typeInto(text, "İcmanın rüknü nedir?");
    const option = (n: number) =>
      [...root.querySelectorAll("input")].find(
        (i) => i.getAttribute("aria-label") === `${n}. şık`
      ) as HTMLInputElement;
    await typeInto(option(1), "Ittifak");
    await typeInto(option(2), "İhtilaf");
    await click(
      root
        .querySelector("form fieldset li")
        ?.querySelector("[role=checkbox]") as HTMLElement
    );
    await pick(
      root.querySelector("form input[role=combobox]") as HTMLInputElement,
      "3. Kıyas"
    );
    await act(async () => {
      text.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    await settle(80);
    expect(actions.saveExamQuestion).toHaveBeenCalledTimes(1);
    // The next question's blank form is open; Vazgeç takes it off.
    expect(
      root
        .querySelector('form[aria-label$=". soru"]')
        ?.getAttribute("aria-label")
    ).toBe("3. soru");
    await click(button(root, "Vazgeç"));
    expect(root.querySelector('form[aria-label$=". soru"]')).toBeNull();
    expect(root.textContent).not.toContain(holding);
    expect(publish().disabled).toBe(false);
  });

  it("gives Yayınla back when a question's form is taken off with Vazgeç or Değişiklikleri bırak (MDRS-248)", async () => {
    const root = await page(ready);
    const holding = "Açık soruyu kaydedin ya da vazgeçin";
    // A blank new form cancelled at once.
    await click(button(root, "Soru ekle"));
    await click(button(root, "Vazgeç"));
    expect(root.textContent).not.toContain(holding);
    // A saved question opened, changed, then let go for a new one.
    await click(button(root, "1. soruyu düzenle"));
    const text = root.querySelector(
      'form[aria-label$=". soru"] textarea'
    ) as HTMLTextAreaElement;
    await typeInto(text, "Kıyasın kaç rüknü vardır?");
    await click(button(root, "Soru ekle"));
    await click(button(dialog(), "Değişiklikleri bırak"));
    await click(button(root, "Vazgeç"));
    expect(root.querySelector('form[aria-label$=". soru"]')).toBeNull();
    expect(root.textContent).not.toContain(holding);
    expect(button(root, "Zamanla").disabled).toBe(false);
  });
});

/** A line of "Yayınla"'s problems, by how it begins. */
const problemLine = (root: HTMLElement, start: string) =>
  [...root.querySelectorAll<HTMLElement>("li > button, li > a")].find((el) =>
    el.textContent?.startsWith(start)
  ) as HTMLElement;
const incompleteSecond = {
  ...question,
  id: "q2",
  number: 2,
  text: "",
  complete: false,
  lacks: ["text"],
};

describe("a publishing problem leads to its place (MDRS-248)", () => {
  it("opens the settings at the length, which takes the caret", async () => {
    const root = await page({
      ...ready,
      durationMinutes: null,
    } as unknown as OnlineExamDraftResponse);
    const line = problemLine(root, "Sınavın süresi girilmedi");
    expect(line.tagName).toBe("BUTTON");
    // Folded shut first: the line opens it again.
    await click(button(root, "Ayarlar"));
    expect(document.getElementById("settings-title-panel")?.hidden).toBe(true);
    await click(line);
    await settle(20);
    expect(document.getElementById("settings-title-panel")?.hidden).toBe(false);
    expect(document.activeElement).toBe(
      document.querySelector("#settings-title-panel input[inputmode=numeric]")
    );
  });

  it("opens the question's form where its line says it lacks a text", async () => {
    const root = await page({
      ...ready,
      questions: [{ ...question, text: "", complete: false, lacks: ["text"] }],
    } as unknown as OnlineExamDraftResponse);
    await click(problemLine(root, "1. sorunun metni yok"));
    await settle(40);
    expect(root.querySelector('form[aria-label="1. soru"]')).not.toBeNull();
    expect(document.activeElement).toBe(
      root.querySelector('form[aria-label="1. soru"] textarea')
    );
  });

  it("asks before a changed form is left for another question's line, and keeps it on Vazgeç-like Soruya dön", async () => {
    const root = await page({
      ...ready,
      questions: [question, incompleteSecond],
    } as unknown as OnlineExamDraftResponse);
    await click(button(root, "1. soruyu düzenle"));
    await typeInto(
      root.querySelector(
        'form[aria-label="1. soru"] textarea'
      ) as HTMLTextAreaElement,
      "Kıyasın kaç rüknü vardır?"
    );
    await click(problemLine(root, "2. sorunun metni yok"));
    await settle(40);
    expect(dialog()?.textContent).toContain(
      "Açık sorudaki değişiklikler kaydedilmedi"
    );
    await click(button(dialog(), "Soruya dön"));
    await settle(40);
    expect(
      (
        root.querySelector(
          'form[aria-label="1. soru"] textarea'
        ) as HTMLTextAreaElement
      ).value
    ).toBe("Kıyasın kaç rüknü vardır?");

    await click(problemLine(root, "2. sorunun metni yok"));
    await settle(40);
    await click(button(dialog(), "Değişiklikleri bırak"));
    await settle(40);
    expect(root.querySelector('form[aria-label="2. soru"]')).not.toBeNull();
  });

  it("begins a new question where the list says there is none", async () => {
    const root = await page({
      ...ready,
      questions: [],
    } as unknown as OnlineExamDraftResponse);
    await click(problemLine(root, "Sınavda hiç soru yok"));
    await settle(20);
    expect(root.querySelector('form[aria-label="1. soru"]')).not.toBeNull();
  });

  it("takes a points total that is not 100 to the questions", async () => {
    const root = await page({
      ...ready,
      problems: [{ kind: "POINTS", total: "90.00" }],
    } as unknown as OnlineExamDraftResponse);
    await click(problemLine(root, "Puanların toplamı 100 değil"));
    await settle(40);
    expect(document.activeElement?.id).toBe("questions-title");
  });

  it("sends the zeroth question's line to the Sınavlar page's anchor", async () => {
    const root = await page({
      ...ready,
      problems: [{ kind: "NO_ZEROTH" }],
    } as unknown as OnlineExamDraftResponse);
    const link = problemLine(root, "Sıfırıncı soru yok");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/ders/c1/sinavlar#course-zeroth");
    await click(link);
    await settle(20);
    expect(push).toHaveBeenCalledWith("/ders/c1/sinavlar#course-zeroth");
  });

  it("asks first when a form holds a change, before the zeroth question's page opens", async () => {
    const root = await page({
      ...ready,
      problems: [{ kind: "NO_ZEROTH" }],
    } as unknown as OnlineExamDraftResponse);
    await click(button(root, "1. soruyu düzenle"));
    await typeInto(
      root.querySelector(
        'form[aria-label="1. soru"] textarea'
      ) as HTMLTextAreaElement,
      "Değişti"
    );
    await click(problemLine(root, "Sıfırıncı soru yok"));
    await settle(40);
    expect(dialog()?.textContent).toContain(
      "Açık sorudaki değişiklikler kaydedilmedi"
    );
    expect(push).not.toHaveBeenCalled();
    await click(button(dialog(), "Değişiklikleri bırak"));
    await settle(40);
    expect(push).toHaveBeenCalledWith("/ders/c1/sinavlar#course-zeroth");
  });

  it("keeps Yayınla shut while a form is open, sends nothing of it, and reads the saved list back on Vazgeç", async () => {
    const root = await page(ready);
    await click(button(root, "1. soruyu düzenle"));
    await typeInto(
      root.querySelector(
        'form[aria-label="1. soru"] textarea'
      ) as HTMLTextAreaElement,
      "Yeni metin"
    );
    expect(button(root, "Zamanla").disabled).toBe(true);
    expect(root.querySelector("[data-question-row]")?.textContent).toContain(
      "Yeni metin"
    );
    expect(actions.saveExamQuestion).not.toHaveBeenCalled();

    await click(button(root, "Vazgeç"));
    expect(
      root.querySelector("[data-question-row]")?.textContent
    ).not.toContain("Yeni metin");
    expect(button(root, "Zamanla").disabled).toBe(false);
  });

  it("leaves a modified click on the zeroth question's link to the browser", async () => {
    const root = await page({
      ...ready,
      problems: [{ kind: "NO_ZEROTH" }],
    } as unknown as OnlineExamDraftResponse);
    const link = problemLine(root, "Sıfırıncı soru yok");
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
    });
    await act(async () => {
      link.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it("asks before the zeroth question's page opens over a new question typed into", async () => {
    const root = await page({
      ...ready,
      problems: [{ kind: "NO_ZEROTH" }],
    } as unknown as OnlineExamDraftResponse);
    await click(button(root, "Soru ekle"));
    await typeInto(
      root.querySelector(
        'form[aria-label="2. soru"] textarea'
      ) as HTMLTextAreaElement,
      "Yeni metin"
    );
    await click(problemLine(root, "Sıfırıncı soru yok"));
    await settle(40);
    expect(dialog()?.textContent).toContain(
      "Açık sorudaki değişiklikler kaydedilmedi"
    );
    expect(push).not.toHaveBeenCalled();
  });
});
