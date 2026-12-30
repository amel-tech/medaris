// @vitest-environment happy-dom
import { resources } from "@medaris/i18n";
import type { OnlineExamDraftResponse } from "@medaris/services/tedrisat";
import { Toaster, ToastProvider } from "@medaris/ui/mds/toast";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExamWorkspace } from "~/features/online-exams/components/exam-workspace";
import { cleanup, click, render, settle } from "./dom";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push }),
}));

const actions = {
  deleteOnlineExam: vi.fn(),
};
vi.mock("~/features/online-exams/notes-actions", () => ({
  setExamQuestionTalebeNotes: vi.fn(),
  replyQuestionNote: vi.fn(),
}));
vi.mock("~/features/online-exams/actions", () => ({
  addExamQuestion: vi.fn(),
  saveExamQuestion: vi.fn(),
  removeExamQuestion: vi.fn(),
  createCourseTopic: vi.fn(),
  setExamQuestionPoints: vi.fn(),
  removeCourseTopic: vi.fn(),
  saveExamSettings: vi.fn(),
  publishOnlineExam: vi.fn(),
  unpublishOnlineExam: vi.fn(),
  deleteOnlineExam: (...a: unknown[]) => actions.deleteOnlineExam(...a),
}));

const draft = {
  id: "e1",
  courseId: "c1",
  kind: "EXAM",
  title: "Ara sınav",
  durationMinutes: 60,
  instructions: null,
  courseTopics: [],
  topicIds: [],
  questions: [],
  problems: [],
  pointsTotal: "0.00",
  status: "DRAFT",
  locked: false,
  startsAt: null,
  latestStartAt: null,
  version: 3,
} as unknown as OnlineExamDraftResponse;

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
const page = (value: OnlineExamDraftResponse) =>
  render(
    wrap(
      <ExamWorkspace
        courseId="c1"
        draft={value}
        timeZone="Europe/Istanbul"
        locale="tr"
      />
    )
  );
const button = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label
  ) as HTMLButtonElement | undefined;
const dialog = () =>
  document.querySelector("[role=alertdialog]") as HTMLElement | null;

afterEach(async () => {
  await cleanup();
  vi.clearAllMocks();
});

describe("deleting a draft exam (MDRS-248)", () => {
  it("ends a draft with Sınavı sil, asks first, then deletes it and opens the Sınavlar list", async () => {
    actions.deleteOnlineExam.mockResolvedValue({
      success: true,
      data: { id: "e1" },
    });
    const root = await page(draft);
    const del = button(root, "Sınavı sil") as HTMLButtonElement;
    expect(del).toBeTruthy();
    // After the publishing section, at the page's end.
    const publish = root.querySelector("#publish-title") as HTMLElement;
    expect(
      publish.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await click(del);
    await settle(60);
    expect(dialog()?.textContent).toContain("“Ara sınav” sınavı silinsin mi?");
    expect(dialog()?.textContent).toContain(
      "Soruları da silinir. Bu işlem geri alınamaz."
    );
    expect(actions.deleteOnlineExam).not.toHaveBeenCalled();

    await click(button(dialog() as HTMLElement, "Sınavı sil") as HTMLElement);
    await settle(60);
    expect(actions.deleteOnlineExam).toHaveBeenCalledWith("e1");
    expect(push).toHaveBeenCalledWith("/ders/c1/sinavlar");
  });

  it("is not offered once the exam is scheduled or published", async () => {
    const scheduled = {
      ...draft,
      status: "SCHEDULED",
      startsAt: "2026-12-02T17:00:00.000Z",
      latestStartAt: "2026-12-02T17:10:00.000Z",
    } as unknown as OnlineExamDraftResponse;
    const root = await page(scheduled);
    expect(button(root, "Sınavı sil")).toBeUndefined();
    expect(root.textContent).not.toContain("Sınavı sil");
  });

  it("is off, with the reason, for a draft a talebe has a sitting of it", async () => {
    const root = await page({
      ...draft,
      locked: true,
    } as unknown as OnlineExamDraftResponse);
    const del = button(root, "Sınavı sil") as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(root.textContent).toContain(
      "Bu sınava bir talebe girdi; artık silinemez."
    );
  });

  it("says a refusal in words and stays on the page", async () => {
    actions.deleteOnlineExam.mockResolvedValue({
      success: false,
      code: "EXAM_LOCKED",
    });
    const root = await page(draft);
    await click(button(root, "Sınavı sil") as HTMLElement);
    await settle(60);
    await click(button(dialog() as HTMLElement, "Sınavı sil") as HTMLElement);
    await settle(60);
    expect(document.body.textContent).toContain(
      "Sınav yayınlanmış ya da bir talebe girmiş; silinemez."
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("leaves a çalışma seti's Seti sil as it was, on its page", async () => {
    const set = {
      ...draft,
      kind: "PRACTICE",
    } as unknown as OnlineExamDraftResponse;
    const root = await page(set);
    expect(button(root, "Sınavı sil")).toBeUndefined();
    expect(button(root, "Seti sil")).toBeTruthy();
  });
});
