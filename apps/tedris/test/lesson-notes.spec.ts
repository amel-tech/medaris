// @vitest-environment happy-dom
import type { LessonNoteResponse } from "@medaris/services/tedrisat";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, render, settle } from "./dom";

/**
 * The notes panel (MDRS-150): the author's notes next to a video, a new note
 * stamped from the YouTube player, or Bunny's (MDRS-264), when there is one,
 * and a typed time when there is not (Drive and other hosts report no
 * position) or the player has not answered. With no video on screen at all,
 * the celse's clock while it is live (MDRS-266).
 */

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  player: { current: null as null | Record<string, unknown> },
  bunny: { current: null as null | Record<string, unknown> },
}));

vi.mock("next-intl", async () => {
  const { resources } = await import("@medaris/i18n");
  return {
    useLocale: () => "tr",
    useTranslations: (namespace: string) => {
      const read = (key: string) =>
        [...namespace.split("."), ...key.split(".")].reduce<unknown>(
          (node, part) => (node as Record<string, unknown>)?.[part],
          resources.tr
        ) as string;
      return (key: string, values?: Record<string, string | number>) =>
        read(key).replace(/\{(\w+)\}/g, (_, name) =>
          String(values?.[name] ?? "")
        );
    },
  };
});

vi.mock("~/features/courses/actions/notes", () => ({
  listLessonNotes: mocks.list,
  createLessonNote: mocks.create,
  updateLessonNote: mocks.update,
  deleteLessonNote: mocks.remove,
}));
vi.mock("../features/courses/actions/notes", () => ({
  listLessonNotes: mocks.list,
  createLessonNote: mocks.create,
  updateLessonNote: mocks.update,
  deleteLessonNote: mocks.remove,
}));

// The real hook loads YouTube's script; the spec decides what the player says.
const frames: Array<string | null> = [];
vi.mock("~/features/courses/youtube-player", () => ({
  useYouTubePlayer: (frameId: string | null) => {
    frames.push(frameId);
    return frameId ? mocks.player.current : null;
  },
}));
vi.mock("../features/courses/youtube-player", () => ({
  useYouTubePlayer: (frameId: string | null) => {
    frames.push(frameId);
    return frameId ? mocks.player.current : null;
  },
}));

// The real hook speaks Player.js to Bunny's frame (bunny-player.spec.ts).
const bunnyFrames: Array<string | null> = [];
vi.mock("~/features/courses/bunny-player", () => ({
  useBunnyPlayer: (frameId: string | null) => {
    bunnyFrames.push(frameId);
    return frameId ? mocks.bunny.current : null;
  },
}));
vi.mock("../features/courses/bunny-player", () => ({
  useBunnyPlayer: (frameId: string | null) => {
    bunnyFrames.push(frameId);
    return frameId ? mocks.bunny.current : null;
  },
}));

const note = (
  id: string,
  over: Partial<LessonNoteResponse> = {}
): LessonNoteResponse => ({
  id,
  lessonId: "l1",
  offsetSeconds: null,
  body: id,
  createdAt: new Date("2026-10-03T18:00:00Z"),
  updatedAt: new Date("2026-10-03T18:00:00Z"),
  ...over,
});

const ok = <T>(data: T) => ({ success: true as const, data });

const player = (position: number) => ({
  position: vi.fn(() => position),
  seekTo: vi.fn(),
});

beforeEach(() => {
  for (const m of [mocks.list, mocks.create, mocks.update, mocks.remove]) {
    m.mockReset();
  }
  mocks.list.mockResolvedValue(ok([]));
  mocks.player.current = null;
  mocks.bunny.current = null;
  frames.length = 0;
  bunnyFrames.length = 0;
});
afterEach(cleanup);

const mount = async (
  props: {
    frameId?: string | null;
    player?: "youtube" | "bunny";
    clock?: {
      startsAt: string | null;
      durationMinutes?: number;
      renderedAt: string;
    };
  } = {}
) => {
  const { LessonNotes } = await import(
    "~/features/courses/components/lesson-notes"
  );
  const host = await render(
    createElement(LessonNotes, { lessonId: "l1", ...props })
  );
  await settle();
  return host;
};

const set = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

const textarea = (host: HTMLElement) =>
  host.querySelector("textarea") as HTMLTextAreaElement;
const timeInput = (host: HTMLElement) =>
  host.querySelector("input") as HTMLInputElement;
const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label)
  ) as HTMLButtonElement;
/** A button by its accessible name's start: the row's actions are icons. */
const named = (host: HTMLElement, name: string) =>
  host.querySelector(`button[aria-label^="${name}"]`) as HTMLButtonElement;
const submit = async (host: HTMLElement) => {
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
};

describe("the panel", () => {
  it("lists the notes the API returns, by position, with their times", async () => {
    mocks.list.mockResolvedValue(
      ok([
        note("ikinci", { offsetSeconds: 754 }),
        note("zamansız"),
        note("birinci", { offsetSeconds: 5 }),
      ])
    );
    const host = await mount();
    expect(mocks.list).toHaveBeenCalledWith("l1");
    const text = host.textContent ?? "";
    expect(text).toContain("Notlarım");
    expect(text).toContain("Yalnızca sen görürsün.");
    expect(text.indexOf("birinci")).toBeLessThan(text.indexOf("ikinci"));
    expect(text.indexOf("ikinci")).toBeLessThan(text.indexOf("zamansız"));
    expect(text).toContain("0:05");
    expect(text).toContain("12:34");
    expect(text).toContain("Zamansız");
  });

  it("renders a note's Markdown and never its HTML", async () => {
    mocks.list.mockResolvedValue(
      ok([note("n1", { body: "**kalın** <img src=x onerror=alert(1)>" })])
    );
    const host = await mount();
    expect(host.querySelector("strong")?.textContent).toBe("kalın");
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("says so when there are no notes, and when they could not be read", async () => {
    const empty = await mount();
    expect(empty.textContent).toContain("henüz notun yok");
    await cleanup();

    mocks.list.mockResolvedValue({ success: false, error: "x", status: 500 });
    const failed = await mount();
    expect(failed.querySelector('[role="alert"]')?.textContent).toContain(
      "yüklenemedi"
    );
    mocks.list.mockResolvedValue(ok([note("geldi")]));
    await click(button(failed, "Yeniden dene"));
    await settle();
    expect(failed.textContent).toContain("geldi");
  });
});

describe("with the YouTube player", () => {
  it("fills the time from the player when the talebe starts writing", async () => {
    mocks.player.current = player(754);
    const host = await mount({ frameId: "recording-frame" });
    expect(frames).toContain("recording-frame");
    expect(bunnyFrames.every((id) => id === null)).toBe(true);
    expect(host.textContent).toContain("Oynatıcıdaki an yazılır");

    await act(async () => {
      textarea(host).dispatchEvent(
        new FocusEvent("focusin", { bubbles: true })
      );
      textarea(host).focus();
    });
    expect(timeInput(host).value).toBe("12:34");
  });

  it("keeps a time the talebe typed, and refills it on 'Şimdiki an'", async () => {
    const control = player(90);
    mocks.player.current = control;
    const host = await mount({ frameId: "live-stream-frame" });
    await set(timeInput(host), "5:00");
    await act(async () => textarea(host).focus());
    expect(timeInput(host).value).toBe("5:00");

    await click(button(host, "Şimdiki an"));
    expect(control.position).toHaveBeenCalled();
    expect(timeInput(host).value).toBe("1:30");
  });

  it("saves the note with the player's position in seconds", async () => {
    mocks.player.current = player(754);
    mocks.create.mockResolvedValue(
      ok(note("yeni", { body: "Yeni not", offsetSeconds: 754 }))
    );
    const host = await mount({ frameId: "recording-frame" });
    await act(async () => textarea(host).focus());
    await set(textarea(host), "Yeni not");
    await submit(host);

    expect(mocks.create).toHaveBeenCalledWith("l1", {
      body: "Yeni not",
      offsetSeconds: 754,
    });
    expect(host.textContent).toContain("Yeni not");
    expect(textarea(host).value).toBe("");
    expect(timeInput(host).value).toBe("");
  });

  it("holds the form while a note is sent, so 'Şimdiki an' or text given then is not wiped by its success", async () => {
    const control = player(90);
    mocks.player.current = control;
    let answer: (value: unknown) => void = () => {};
    mocks.create.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const host = await mount({ frameId: "live-stream-frame" });
    await set(timeInput(host), "0:30");
    await set(textarea(host), "İlk not");
    await submit(host);
    expect(mocks.create).toHaveBeenCalledWith("l1", {
      body: "İlk not",
      offsetSeconds: 30,
    });

    // The success empties the form: what is put in now could only be lost.
    const asked = control.position.mock.calls.length;
    expect(button(host, "Şimdiki an").disabled).toBe(true);
    await click(button(host, "Şimdiki an"));
    expect(control.position.mock.calls.length).toBe(asked);
    expect(textarea(host).readOnly).toBe(true);
    expect(timeInput(host).readOnly).toBe(true);

    await act(async () =>
      answer(ok(note("n1", { body: "İlk not", offsetSeconds: 30 })))
    );
    await settle();
    expect(host.textContent).toContain("İlk not");
    expect(textarea(host).value).toBe("");
    expect(textarea(host).readOnly).toBe(false);
    expect(timeInput(host).readOnly).toBe(false);
    await click(button(host, "Şimdiki an"));
    expect(timeInput(host).value).toBe("1:30");
  });

  it("moves the player when a note's time is pressed", async () => {
    const control = player(0);
    mocks.player.current = control;
    mocks.list.mockResolvedValue(ok([note("n1", { offsetSeconds: 754 })]));
    const host = await mount({ frameId: "recording-frame" });
    await click(button(host, "12:34"));
    expect(control.seekTo).toHaveBeenCalledWith(754);
  });
});

describe("with the Bunny player (MDRS-264)", () => {
  it("reads Bunny's frame, not YouTube's, and fills the time from it when the talebe starts writing", async () => {
    mocks.player.current = player(1);
    mocks.bunny.current = player(754);
    const host = await mount({ frameId: "watch-frame", player: "bunny" });
    expect(bunnyFrames).toContain("watch-frame");
    expect(frames.every((id) => id === null)).toBe(true);
    expect(host.textContent).toContain("Oynatıcıdaki an yazılır");

    await act(async () => textarea(host).focus());
    expect(timeInput(host).value).toBe("12:34");
  });

  it("moves Bunny's player when a note's time is pressed, and 'Şimdiki an' reads it", async () => {
    const control = player(90);
    mocks.bunny.current = control;
    mocks.list.mockResolvedValue(ok([note("n1", { offsetSeconds: 754 })]));
    const host = await mount({ frameId: "watch-frame", player: "bunny" });
    await click(button(host, "12:34"));
    expect(control.seekTo).toHaveBeenCalledWith(754);
    await click(button(host, "Şimdiki an"));
    expect(timeInput(host).value).toBe("1:30");
  });

  it("takes a typed time until the player answers", async () => {
    mocks.list.mockResolvedValue(ok([note("n1", { offsetSeconds: 754 })]));
    const host = await mount({ frameId: "watch-frame", player: "bunny" });
    expect(host.textContent).toContain(
      "İsteğe bağlı: oynatıcıdaki süreyi yaz."
    );
    expect(button(host, "Şimdiki an")).toBeUndefined();
    expect(named(host, "Videoyu 12:34 anına götür")).toBeNull();
    expect(host.querySelector("ul > li .mds-badge")?.textContent).toBe("12:34");
    await act(async () => textarea(host).focus());
    expect(timeInput(host).value).toBe("");
  });
});

describe("without a player to read (Drive and other hosts)", () => {
  it("offers a typed time and no button to take one from the player", async () => {
    const host = await mount({ frameId: null });
    expect(host.textContent).toContain(
      "İsteğe bağlı: oynatıcıdaki süreyi yaz."
    );
    expect(button(host, "Şimdiki an")).toBeUndefined();
    await act(async () => textarea(host).focus());
    expect(timeInput(host).value).toBe("");
  });

  it("saves the typed time as seconds", async () => {
    mocks.create.mockResolvedValue(ok(note("yeni", { offsetSeconds: 754 })));
    const host = await mount({ frameId: null });
    await set(textarea(host), "Kayıttan not");
    await set(timeInput(host), "12:34");
    await submit(host);
    expect(mocks.create).toHaveBeenCalledWith("l1", {
      body: "Kayıttan not",
      offsetSeconds: 754,
    });
  });

  it("saves a note with the time left empty, as no position", async () => {
    mocks.create.mockResolvedValue(ok(note("yeni")));
    const host = await mount({ frameId: null });
    await set(textarea(host), "Zamansız not");
    await submit(host);
    expect(mocks.create).toHaveBeenCalledWith("l1", {
      body: "Zamansız not",
      offsetSeconds: null,
    });
  });

  it("does not save a time that is not one, nor an empty note", async () => {
    const host = await mount({ frameId: null });
    await set(textarea(host), "Not");
    await set(timeInput(host), "12:75");
    await submit(host);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "12:34 ya da 1:02:03"
    );

    await set(timeInput(host), "");
    await set(textarea(host), "   ");
    await submit(host);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "boş olamaz"
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("shows a time as a plain label, not a button that seeks", async () => {
    mocks.list.mockResolvedValue(ok([note("n1", { offsetSeconds: 754 })]));
    const host = await mount({ frameId: null });
    expect(button(host, "12:34")).toBeUndefined();
    expect(host.textContent).toContain("12:34");
  });
});

describe("with no video on screen, on the celse's clock (MDRS-266)", () => {
  const START = new Date("2026-10-11T18:00:00.000Z");
  const at = (seconds: number) => new Date(START.getTime() + seconds * 1000);
  const clockAt = (renderedAt: Date) => ({
    startsAt: START.toISOString(),
    durationMinutes: 60,
    renderedAt: renderedAt.toISOString(),
  });
  /** The panel as the page draws it at `now`, with the browser's clock there too. */
  const mountAt = async (now: Date) => {
    vi.setSystemTime(now);
    return mount({ frameId: null, clock: clockAt(now) });
  };
  const focusBody = async (host: HTMLElement) =>
    act(async () => textarea(host).focus());
  const hintOf = (host: HTMLElement) =>
    document.getElementById(
      timeInput(host).getAttribute("aria-describedby") ?? ""
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fills the time since the start when the talebe starts writing, while the celse is live", async () => {
    const host = await mountAt(at(845));
    expect(frames.every((frame) => frame === null)).toBe(true);
    await focusBody(host);
    expect(timeInput(host).value).toBe("14:05");
  });

  it("names the field for the celse and says, in sight, where the time comes from", async () => {
    const host = await mountAt(at(845));
    expect(timeInput(host).getAttribute("aria-label")).toBe("Celsedeki an");
    const hint = hintOf(host);
    expect(hint?.textContent).toBe(
      "Celsenin başından beri geçen süre yazılır; değiştirebilir ya da boş bırakabilirsin."
    );
    expect(hint?.classList.contains("mds-visually-hidden")).toBe(false);
    expect(host.textContent).not.toContain("oynatıcı");
  });

  it("refills it on 'Şimdiki an' from the clock at that moment, and keeps a typed time", async () => {
    const host = await mountAt(at(845));
    await set(timeInput(host), "3:00");
    await focusBody(host);
    expect(timeInput(host).value).toBe("3:00");

    vi.setSystemTime(at(940));
    await click(button(host, "Şimdiki an"));
    expect(timeInput(host).value).toBe("15:40");
  });

  it("saves the time from the clock, or the one the talebe corrected it to", async () => {
    mocks.create.mockResolvedValue(ok(note("yeni", { offsetSeconds: 845 })));
    const host = await mountAt(at(845));
    await focusBody(host);
    await set(textarea(host), "Zoom derste: nehy lâ ile");
    await submit(host);
    expect(mocks.create).toHaveBeenLastCalledWith("l1", {
      body: "Zoom derste: nehy lâ ile",
      offsetSeconds: 845,
    });
    // the form is empty again, and the next note takes the clock anew
    expect(timeInput(host).value).toBe("");

    vi.setSystemTime(at(1000));
    await focusBody(host);
    await act(async () => textarea(host).blur());
    await focusBody(host);
    expect(timeInput(host).value).toBe("16:40");
    await set(timeInput(host), "13:30");
    await set(textarea(host), "Kayıt geç başladı");
    await submit(host);
    expect(mocks.create).toHaveBeenLastCalledWith("l1", {
      body: "Kayıt geç başladı",
      offsetSeconds: 810,
    });
  });

  it.each([
    ["before the celse starts", -600],
    ["once it is over", 3600],
    ["a day after", 86_400],
  ])("leaves the time empty %s, to be typed or left out", async (_label, seconds) => {
    const host = await mountAt(at(seconds));
    expect(button(host, "Şimdiki an")).toBeUndefined();
    await focusBody(host);
    expect(timeInput(host).value).toBe("");
    expect(timeInput(host).getAttribute("aria-label")).toBe("Celsedeki an");
    expect(hintOf(host)?.textContent).toBe(
      "İsteğe bağlı: celsenin başından beri geçen süreyi yaz."
    );
  });

  it("leaves it empty on a celse without a time", async () => {
    vi.setSystemTime(at(845));
    const host = await mount({
      frameId: null,
      clock: { startsAt: null, renderedAt: at(845).toISOString() },
    });
    expect(button(host, "Şimdiki an")).toBeUndefined();
    await focusBody(host);
    expect(timeInput(host).value).toBe("");
  });

  it("takes the clock once the celse begins while the page is open", async () => {
    const host = await mountAt(at(-20));
    expect(button(host, "Şimdiki an")).toBeUndefined();

    // the half-minute tick after the start
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(button(host, "Şimdiki an")).toBeDefined();
    await focusBody(host);
    expect(timeInput(host).value).toBe("0:10");
  });

  it("draws its first paint from the instant the server rendered at", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { LessonNotes } = await import(
      "~/features/courses/components/lesson-notes"
    );
    // the browser's clock says the celse has not begun; the server said live
    vi.setSystemTime(at(-3600));
    const live = renderToStaticMarkup(
      createElement(LessonNotes, { lessonId: "l1", clock: clockAt(at(845)) })
    );
    expect(live).toContain("Şimdiki an");
    expect(live).toContain("Celsenin başından beri geçen süre yazılır");

    const ahead = renderToStaticMarkup(
      createElement(LessonNotes, { lessonId: "l1", clock: clockAt(at(-60)) })
    );
    expect(ahead).not.toContain("Şimdiki an");
    expect(ahead).toContain("celsenin başından beri geçen süreyi yaz");
  });

  it("shows a note's time as a label: there is no player to move", async () => {
    mocks.list.mockResolvedValue(ok([note("n1", { offsetSeconds: 754 })]));
    const host = await mountAt(at(845));
    expect(button(host, "12:34")).toBeUndefined();
    expect(host.textContent).toContain("12:34");
  });

  it("names the field for the celse when a note is edited", async () => {
    mocks.list.mockResolvedValue(ok([note("n1", { offsetSeconds: 754 })]));
    const host = await mountAt(at(845));
    await click(named(host, "Notu düzenle, 12:34"));
    const field = host.querySelector("li input") as HTMLInputElement;
    expect(field.getAttribute("aria-label")).toBe("Celsedeki an");
    expect(
      document.getElementById(field.getAttribute("aria-describedby") ?? "")
        ?.textContent
    ).toBe("İsteğe bağlı: celsenin başından beri geçen süreyi yaz.");
  });
});

describe("editing and deleting", () => {
  it("edits the body and the time, and re-places the note", async () => {
    mocks.list.mockResolvedValue(
      ok([
        note("a", { body: "ilk", offsetSeconds: 10 }),
        note("b", { body: "ikinci", offsetSeconds: 20 }),
      ])
    );
    mocks.update.mockResolvedValue(
      ok(note("a", { body: "ilk (düzeltildi)", offsetSeconds: 30 }))
    );
    const host = await mount();
    await click(named(host, "Notu düzenle, 0:10"));
    const body = host.querySelector("li textarea");
    const inputs = host.querySelectorAll("li input");
    await set(body as HTMLTextAreaElement, "ilk (düzeltildi)");
    await set(inputs[inputs.length - 1] as HTMLInputElement, "0:30");
    await click(button(host, "Kaydet"));
    await settle();

    expect(mocks.update).toHaveBeenCalledWith("l1", "a", {
      body: "ilk (düzeltildi)",
      offsetSeconds: 30,
    });
    const text = host.textContent ?? "";
    expect(text.indexOf("ikinci")).toBeLessThan(
      text.indexOf("ilk (düzeltildi)")
    );
  });

  it("clears a note's time when the field is emptied", async () => {
    mocks.list.mockResolvedValue(ok([note("a", { offsetSeconds: 10 })]));
    mocks.update.mockResolvedValue(ok(note("a", { offsetSeconds: null })));
    const host = await mount();
    await click(named(host, "Notu düzenle, 0:10"));
    const inputs = host.querySelectorAll("li input");
    await set(inputs[inputs.length - 1] as HTMLInputElement, "");
    await click(button(host, "Kaydet"));
    await settle();
    expect(mocks.update).toHaveBeenCalledWith("l1", "a", {
      body: "a",
      offsetSeconds: null,
    });
  });

  it("asks before deleting, then removes the note", async () => {
    mocks.list.mockResolvedValue(ok([note("a"), note("b")]));
    mocks.remove.mockResolvedValue(ok(undefined));
    const host = await mount();
    await click(named(host, "Notu sil, Zamansız"));
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Silinsin mi?");

    const confirm = [...host.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("Sil")
    );
    await click(confirm[0]);
    await settle();
    expect(mocks.remove).toHaveBeenCalledWith("l1", "a");
    expect(host.querySelectorAll("li")).toHaveLength(1);
  });

  it("keeps 'Vazgeç' off while a change is sent: the change would be saved all the same", async () => {
    mocks.list.mockResolvedValue(
      ok([note("a", { body: "ilk", offsetSeconds: 10 })])
    );
    let answer: (value: unknown) => void = () => {};
    mocks.update.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const host = await mount();
    await click(named(host, "Notu düzenle, 0:10"));
    await set(
      host.querySelector("li textarea") as HTMLTextAreaElement,
      "ilk (düzeltildi)"
    );
    await click(button(host, "Kaydet"));
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(button(host, "Vazgeç").disabled).toBe(true);
    await click(button(host, "Vazgeç"));
    expect(host.querySelector("li textarea")).not.toBeNull();

    await act(async () =>
      answer(ok(note("a", { body: "ilk (düzeltildi)", offsetSeconds: 10 })))
    );
    await settle();
    expect(host.querySelector("li textarea")).toBeNull();
    expect(host.textContent).toContain("ilk (düzeltildi)");
  });

  it("keeps 'Vazgeç' off while a delete runs: the note would be deleted all the same", async () => {
    mocks.list.mockResolvedValue(ok([note("a"), note("b")]));
    let answer: (value: unknown) => void = () => {};
    mocks.remove.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const host = await mount();
    await click(named(host, "Notu sil, Zamansız"));
    const confirm = [...host.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("Sil")
    );
    await click(confirm[0]);
    expect(mocks.remove).toHaveBeenCalledWith("l1", "a");
    expect(button(host, "Vazgeç").disabled).toBe(true);
    await click(button(host, "Vazgeç"));
    expect(host.textContent).toContain("Silinsin mi?");

    await act(async () => answer(ok(undefined)));
    await settle();
    expect(host.querySelectorAll("li")).toHaveLength(1);
  });

  it("says when the API refused the write, and keeps what was typed", async () => {
    mocks.create.mockResolvedValue({
      success: false,
      error: "x",
      status: 403,
    });
    const host = await mount();
    await set(textarea(host), "Not");
    await submit(host);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "derse kayıtlı olman gerekir"
    );
    expect(textarea(host).value).toBe("Not");
  });
});

describe("laid out for use while watching (MDRS-280)", () => {
  it("names the panel and who reads it on one line, with no card header to stretch", async () => {
    const host = await mount();
    const heading = host.querySelector("h2") as HTMLElement;
    expect(heading.textContent).toBe("Notlarım");
    const caption = heading.nextElementSibling as HTMLElement;
    expect(caption.textContent).toBe("Yalnızca sen görürsün.");
    expect(heading.parentElement?.getAttribute("class")).toContain("flex-wrap");
    // a .mds-card__title in a column (flex: 1 1 12ch) was 144px tall: the
    // blank space above "Notlarım"
    expect(
      host.querySelector(".mds-card__header, .mds-card__title")
    ).toBeNull();
  });

  it("starts the note at two lines that grow with the text, labelled for assistive tech", async () => {
    const host = await mount();
    const body = textarea(host);
    expect(body.getAttribute("rows")).toBe("2");
    expect(body.getAttribute("class")).toContain("field-sizing-content");
    expect(body.getAttribute("aria-label")).toBe("Not");
    expect(body.getAttribute("placeholder")).toBe("Notunu yaz…");
  });

  it("says Markdown is welcome only once the talebe writes, and counts only near the limit", async () => {
    const host = await mount();
    expect(host.textContent).not.toContain("Markdown");
    expect(host.textContent).not.toContain("4000");

    await set(textarea(host), "Bâb-ı evvel");
    expect(host.textContent).toContain("Markdown yazabilirsin.");
    expect(host.textContent).not.toContain("/4000");

    await set(textarea(host), "a".repeat(3599));
    expect(host.textContent).not.toContain("/4000");
    await set(textarea(host), "a".repeat(3600));
    expect(host.textContent).toContain("3600/4000 karakter");
  });

  it("puts the time next to the add button, typed with an honest placeholder when nothing reports it", async () => {
    const host = await mount({ frameId: null });
    const time = timeInput(host);
    expect(time.getAttribute("aria-label")).toBe("Videodaki an");
    expect(time.getAttribute("placeholder")).toBe("dk:sn");
    const add = button(host, "Notu ekle");
    // the field's row is the add button's row
    expect(add.parentElement?.contains(time)).toBe(true);
    const hint = document.getElementById(
      time.getAttribute("aria-describedby") ?? ""
    );
    expect(hint?.textContent).toBe("İsteğe bağlı: oynatıcıdaki süreyi yaz.");
    expect(hint?.classList.contains("mds-visually-hidden")).toBe(false);
  });

  it("with a player, offers 'Şimdiki an' beside the field and keeps the help for assistive tech", async () => {
    mocks.player.current = player(65);
    const host = await mount({ frameId: "recording-frame" });
    const time = timeInput(host);
    const add = button(host, "Notu ekle");
    const current = button(host, "Şimdiki an");
    expect(add.parentElement?.contains(time)).toBe(true);
    expect(add.parentElement?.contains(current)).toBe(true);
    const hint = document.getElementById(
      time.getAttribute("aria-describedby") ?? ""
    );
    expect(hint?.textContent).toBe(
      "Oynatıcıdaki an yazılır; değiştirebilir ya da boş bırakabilirsin."
    );
    expect(hint?.classList.contains("mds-visually-hidden")).toBe(true);
    expect(host.textContent).not.toContain("İsteğe bağlı");
    await click(current);
    expect(time.value).toBe("1:05");
  });

  it("reads each note as a timeline row: its time, its text, then its actions", async () => {
    mocks.list.mockResolvedValue(
      ok([note("n1", { body: "Bâb-ı evvel", offsetSeconds: 135 })])
    );
    const host = await mount();
    const row = host.querySelector("ul > li") as HTMLElement;
    const [time, body, actions] = [...row.children];
    expect(time.textContent).toBe("2:15");
    expect(body.textContent).toBe("Bâb-ı evvel");
    expect(
      [...actions.querySelectorAll("button")].map((b) =>
        b.getAttribute("aria-label")
      )
    ).toEqual(["Notu düzenle, 2:15", "Notu sil, 2:15"]);
    // in a narrow panel the text goes under the time; from 30rem beside it
    expect(body.getAttribute("class")).toContain("col-span-2");
    expect(body.getAttribute("class")).toContain("@min-[30rem]:col-start-2");
  });

  it("says there are no notes in one short line", async () => {
    const host = await mount();
    const section = host.querySelector("section") as HTMLElement;
    expect(section.lastElementChild?.textContent).toBe(
      "Bu celse için henüz notun yok."
    );
    expect(section.querySelector("ul")).toBeNull();
  });
});

describe("notes panel strings", () => {
  it("has every key in every locale", async () => {
    const { resources } = await import("@medaris/i18n");
    const keys = Object.keys(resources.tr.tedrisLearn.LessonNotes).sort();
    for (const locale of ["en", "ar"] as const) {
      expect(
        Object.keys(resources[locale].tedrisLearn.LessonNotes).sort()
      ).toEqual(keys);
    }
  });
});
