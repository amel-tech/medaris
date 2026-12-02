// @vitest-environment happy-dom
import { resources } from "@medaris/i18n";
import { Toaster, ToastProvider } from "@medaris/ui/mds/toast";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SigaGeneratorDialog } from "~/features/decks/components/siga-generator-dialog";
import { cleanup, click, key, render, settle, type as typeInto } from "./dom";

const createCards = vi.fn();
const onClose = vi.fn();
const refresh = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("~/features/decks/actions", () => ({
  createCards: (deckId: string, bodies: unknown) => createCards(deckId, bodies),
}));

const mount = () =>
  render(
    <NextIntlClientProvider
      locale="tr"
      timeZone="Europe/Istanbul"
      messages={{ nazar: resources.tr.nazar }}
    >
      <ToastProvider>
        <SigaGeneratorDialog
          deckId="deck-1"
          cardType="VOCABULARY"
          onClose={onClose}
        />
        <Toaster />
      </ToastProvider>
    </NextIntlClientProvider>
  );

const dialog = () => document.querySelector(".mds-dialog") as HTMLElement;
const button = (label: string) =>
  [...dialog().querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  ) as HTMLButtonElement;
const field = (name: string) =>
  dialog().querySelector(`input[name=${name}]`) as HTMLInputElement;
const faces = () =>
  [...dialog().querySelectorAll("li input")] as HTMLInputElement[];
const tick = async (label: string) =>
  click(
    [...dialog().querySelectorAll("label")].find((l) =>
      l.textContent?.startsWith(label)
    ) as HTMLElement
  );

beforeEach(() => {
  createCards.mockReset();
  createCards.mockResolvedValue({ success: true, data: { count: 28 } });
  onClose.mockReset();
  refresh.mockReset();
});
afterEach(cleanup);

describe("Sîgaları üret: the Emsile-i Muhtelife", () => {
  it("drafts the 24 cards of a word, each the Arabic, the sîga's name and the meaning", async () => {
    await mount();
    await typeInto(field("root"), "نَصَرَ");
    await typeInto(field("mastar"), "yardım etmek");
    await click(button("Önizle"));
    const inputs = faces();
    expect(inputs).toHaveLength(72);
    expect(inputs.slice(9, 12).map((input) => input.value)).toEqual([
      "نَاصِرٌ",
      "İsm-i fâil",
      "yardım eden",
    ]);
    expect(inputs[9].getAttribute("dir")).toBe("rtl");
    expect(inputs.slice(42, 45).map((input) => input.value)).toEqual([
      "مَنْصَرٌ",
      "İsm-i zaman-mekân / masdar-ı mîmî",
      "yardım etme zamanı / yeri",
    ]);
    expect(inputs.slice(-6).map((input) => input.value)).toEqual([
      "مَا أَنْصَرَهُ",
      "Fiil-i taaccüb-i evvel",
      "ne acayip yardım etti",
      "أَنْصِرْ بِهِ",
      "Fiil-i taaccüb-i sânî",
      "ne acayip yardım etti",
    ]);
    expect(button("24 kartı kaydet")).toBeDefined();
  });

  it("saves the name in the meta and the meaning alone on the back, as corrected", async () => {
    createCards.mockResolvedValue({ success: true, data: { count: 24 } });
    await mount();
    await typeInto(field("root"), "نَصَرَ");
    await typeInto(field("mastar"), "yardım etmek");
    await click(button("Önizle"));
    await typeInto(faces()[10], "İsm-i fâil (müzekker)");
    await click(button("24 kartı kaydet"));
    await settle();
    expect(createCards).toHaveBeenCalledTimes(1);
    const [deckId, bodies] = createCards.mock.calls[0];
    expect(deckId).toBe("deck-1");
    expect(bodies).toHaveLength(24);
    expect(bodies[3]).toEqual({
      type: "VOCABULARY",
      contentFront: "نَاصِرٌ",
      contentBack: "yardım eden",
      contentMeta: {
        siga: "İsm-i fâil (müzekker)",
        kok: "ن ص ر",
        bab: "nasara",
        emsile: "ismi_fail",
      },
    });
    expect(bodies[0].contentBack).toBe("yardım etti");
    expect(bodies[0].contentMeta.siga).toBe("Fiil-i mâzî");
  });

  it("does not save while the meanings are empty (no mastar)", async () => {
    await mount();
    await typeInto(field("root"), "نَصَرَ");
    await click(button("Önizle"));
    await click(button("24 kartı kaydet"));
    await settle();
    expect(createCards).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain("3 ile 5000");
  });
});

describe("Sîgaları üret: the Emsile-i Muttarıde, the mâzî and the muzâri conjugated", () => {
  const fill = async () => {
    await typeInto(field("root"), "ن ص ر");
    await tick("Emsile-i Muhtelife");
    await tick("Emsile-i Muttarıde");
    await typeInto(field("maziMeaning"), "yardım etti");
    await typeInto(field("muzariMeaning"), "yardım ediyor");
  };

  it("says what is wrong with a root it cannot conjugate, and drafts nothing", async () => {
    await mount();
    await typeInto(field("root"), "قول");
    await click(button("Önizle"));
    expect(dialog().textContent).toContain(
      "Hemzeli ya da illetli kök bu üreticide yok"
    );
    expect(faces()).toHaveLength(0);
  });

  it("previews the 28 sîgas as editable drafts, Arabic set right to left", async () => {
    await mount();
    await fill();
    await click(button("Önizle"));
    const inputs = faces();
    expect(inputs).toHaveLength(56);
    expect(inputs[0].value).toBe("نَصَرَ");
    expect(inputs[0].getAttribute("dir")).toBe("rtl");
    expect(inputs[0].getAttribute("lang")).toBe("ar");
    expect(inputs[1].value).toBe("O (erkek) yardım etti");
    expect(dialog().textContent).toContain("Gâib · müfred");
    expect(dialog().textContent).toContain("Mütekellim · maa'l-gayr");
    expect(button("28 kartı kaydet")).toBeDefined();
  });

  it("saves the cards as corrected, each with its sîga, in one call", async () => {
    await mount();
    await fill();
    await click(button("Önizle"));
    await typeInto(faces()[1], "O yardım etti");
    await click(button("28 kartı kaydet"));
    await settle();
    expect(createCards).toHaveBeenCalledTimes(1);
    const [, bodies] = createCards.mock.calls[0];
    expect(bodies).toHaveLength(28);
    expect(bodies[0]).toEqual({
      type: "VOCABULARY",
      contentFront: "نَصَرَ",
      contentBack: "O yardım etti",
      contentMeta: {
        kok: "ن ص ر",
        bab: "nasara",
        kip: "mazi",
        bina: "malum",
        sahis: "gaib",
        cinsiyet: "muzekker",
        sayi: "mufred",
      },
    });
    expect(bodies[27].contentMeta).toMatchObject({
      kip: "muzari",
      sahis: "mutekellim",
      sayi: "cem",
    });
    expect(onClose).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
  });

  it("offers only the two Emsiles, and drafts both when both are ticked", async () => {
    await mount();
    const boxes = [...dialog().querySelectorAll("label")]
      .map((l) => l.textContent?.trim())
      .filter((text) => text?.startsWith("Emsile-i"));
    expect(boxes).toEqual([
      "Emsile-i Muhtelife (24 sîga)",
      "Emsile-i Muttarıde",
    ]);
    await fill();
    await tick("Emsile-i Muhtelife");
    await typeInto(field("mastar"), "yardım etmek");
    await click(button("Önizle"));
    expect(faces()).toHaveLength(72 + 56);
    expect(
      [...dialog().querySelectorAll("h3")].map((h) => h.textContent)
    ).toEqual([
      "Emsile-i Muhtelife",
      "Emsile-i Muttarıde · Mâzî",
      "Emsile-i Muttarıde · Muzâri",
    ]);
    expect(button("52 kartı kaydet")).toBeDefined();
  });

  it("goes back to the word without losing what was typed", async () => {
    await mount();
    await fill();
    await click(button("Önizle"));
    await click(button("Geri"));
    expect(field("root").value).toBe("ن ص ر");
    expect(field("maziMeaning").value).toBe("yardım etti");
  });

  it("labels each draft's faces with its sîga, and keeps the dialog open while saving", async () => {
    let finish: (value: unknown) => void = () => undefined;
    createCards.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await mount();
    await fill();
    await click(button("Önizle"));
    const legends = [...dialog().querySelectorAll("li fieldset > legend")];
    expect(legends).toHaveLength(28);
    expect(legends[0].textContent).toBe("Gâib · müfred");
    await click(button("28 kartı kaydet"));
    expect(button("Geri").disabled).toBe(true);
    await key(document.activeElement ?? dialog(), "Escape");
    expect(onClose).not.toHaveBeenCalled();
    finish({ success: true, data: { count: 28 } });
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ties the error to the boxes when none is ticked", async () => {
    await mount();
    await typeInto(field("root"), "ن ص ر");
    await tick("Emsile-i Muhtelife");
    await click(button("Önizle"));
    const error = dialog().querySelector(".mds-error") as HTMLElement;
    expect(error.textContent).toBe("En az birini seçin.");
    const boxes = [...dialog().querySelectorAll("[role=checkbox]")];
    expect(boxes).toHaveLength(2);
    expect(
      boxes.every((b) => b.getAttribute("aria-describedby")?.includes(error.id))
    ).toBe(true);
  });
});
