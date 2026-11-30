// @vitest-environment happy-dom
import { resources } from "@medaris/i18n";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardTile } from "~/features/decks/components/card-tile";
import type { CardFact } from "~/features/decks/decks";
import { cleanup, render } from "./dom";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("~/features/decks/actions", () => ({ updateCard: vi.fn() }));

const wrap = (node: ReactElement) =>
  render(
    <NextIntlClientProvider
      locale="tr"
      timeZone="Europe/Istanbul"
      messages={{ nazar: resources.tr.nazar }}
    >
      {node}
    </NextIntlClientProvider>
  );

const card = (contentFront: string, contentBack: string) =>
  ({
    id: "card-1",
    type: "VOCABULARY",
    contentFront,
    contentBack,
  }) as CardFact;

/** The spans of the tile's text column, top to bottom. */
const lines = () =>
  [
    ...(document.querySelector('span[lang="ar"]')?.parentElement?.children ??
      []),
  ].map((span) => ({
    text: span.textContent,
    className: span.getAttribute("class") ?? "",
    title: span.getAttribute("title"),
  }));

afterEach(cleanup);

describe("CardTile", () => {
  it("shows a sîga card as three lines: the Arabic, its name, its meaning", async () => {
    await wrap(
      <CardTile
        card={card("نَاصِرٌ", "İsm-i fâil: yardım eden")}
        busy={false}
        onRemove={() => {}}
      />
    );
    const [arabic, name, meaning] = lines();
    expect(arabic?.text).toBe("نَاصِرٌ");
    expect(name?.text).toBe("İsm-i fâil");
    expect(meaning?.text).toBe("yardım eden");
  });

  it("keeps every tile the same size: one Arabic line, a two-line meaning", async () => {
    await wrap(
      <CardTile
        card={card(
          "مَا أَنْصَرَهُ وَأَنْصِرْ بِهِ",
          "Fi'l-i taaccüb: ne acayip yardım etti"
        )}
        busy={false}
        onRemove={() => {}}
      />
    );
    const [arabic, name, meaning] = lines();
    expect(arabic?.className).toContain("truncate");
    expect(arabic?.title).toBe("مَا أَنْصَرَهُ وَأَنْصِرْ بِهِ");
    expect(name?.className).toContain("line-clamp-2");
    expect(meaning?.className).toContain("line-clamp-2");
    expect(meaning?.className).toContain("min-h-[2lh]");
    expect(meaning?.title).toBe("ne acayip yardım etti");
  });

  it("shows a back without a name as the meaning alone", async () => {
    await wrap(
      <CardTile card={card("كِتَابٌ", "kitap")} busy={false} onRemove={() => {}} />
    );
    const texts = lines().map((line) => line.text);
    expect(texts).toEqual(["كِتَابٌ", "kitap"]);
  });
});
