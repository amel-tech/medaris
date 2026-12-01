import { describe, expect, it } from "vitest";
import {
  cardBackParts,
  cardBody,
  cardDraftOf,
  cardProblems,
  coverInitials,
  createDeckBody,
  type DeckFact,
  deckDraftOf,
  deckPatch,
  deckProblems,
  deckTotals,
  importFileProblem,
  importRowProblems,
  masteredPercent,
  newCardDraft,
  parsePastedCards,
} from "~/features/decks/decks";

const deck: DeckFact = {
  id: "d-1",
  title: "Nahiv Temelleri",
  description: null,
  cardType: "VOCABULARY",
  cardCount: 36,
  weekId: "w-1",
  weekNumber: 5,
  draft: false,
  masteredRatio: 0.62,
  enrolledCount: 12,
};

describe("the deck list", () => {
  it("reads the cover initials of at most two words", () => {
    expect(coverInitials("Nahiv Temelleri")).toBe("NT");
    expect(coverInitials("  Sarf  ")).toBe("S");
    expect(coverInitials("")).toBe("");
  });

  it("rounds the mastered share to a whole percent and clamps it", () => {
    expect(masteredPercent(0.62)).toBe(62);
    expect(masteredPercent(2)).toBe(100);
    expect(masteredPercent(-1)).toBe(0);
  });

  it("totals the decks, their cards and the course's talebe", () => {
    expect(deckTotals([deck, { ...deck, id: "d-2", cardCount: 4 }])).toEqual({
      decks: 2,
      cards: 40,
      students: 12,
    });
    expect(deckTotals([])).toEqual({ decks: 0, cards: 0, students: 0 });
  });
});

describe("the deck form", () => {
  it("asks for a title of 5 to 100 characters", () => {
    expect(deckProblems({ ...deckDraftOf(deck), title: "" }).title).toBe(
      "required"
    );
    expect(deckProblems({ ...deckDraftOf(deck), title: "abc" }).title).toBe(
      "length"
    );
    expect(deckProblems(deckDraftOf(deck))).toEqual({});
  });

  it("sends no empty description or week on create", () => {
    expect(
      createDeckBody({
        title: " Sarf ",
        description: "  ",
        cardType: "HADEETH",
        weekId: "",
        draft: true,
      })
    ).toEqual({ title: "Sarf", cardType: "HADEETH", draft: true });
  });

  it("sends only the keys that changed, and null for a cleared one", () => {
    expect(deckPatch(deck, deckDraftOf(deck))).toEqual({});
    expect(
      deckPatch(deck, { ...deckDraftOf(deck), weekId: "", draft: true })
    ).toEqual({ weekId: null, draft: true });
  });
});

describe("the card form", () => {
  it("asks for both faces of 3 to 5000 characters", () => {
    expect(cardProblems(newCardDraft("VOCABULARY"))).toEqual({
      contentFront: "required",
      contentBack: "required",
    });
    expect(
      cardProblems({
        type: "VOCABULARY",
        contentFront: "أهلاً",
        siga: "",
        contentBack: "selam",
      })
    ).toEqual({});
  });
});

describe("pasting cards into Kart ekle", () => {
  it("reads Excel's two columns and ön;arka lines, one card per line", () => {
    const pasted = "نَصَرَ\tyardım etti\n\nنَصَرَا ; ikisi yardım etti \r\n";
    expect(parsePastedCards(pasted, "VOCABULARY")).toEqual({
      drafts: [
        {
          type: "VOCABULARY",
          contentFront: "نَصَرَ",
          siga: "",
          contentBack: "yardım etti",
        },
        {
          type: "VOCABULARY",
          contentFront: "نَصَرَا",
          siga: "",
          contentBack: "ikisi yardım etti",
        },
      ],
      skipped: [],
    });
  });

  it("skips a line without a back or with a too short face, and names it", () => {
    const pasted = "نَصَرَ;yardım etti\nyalnız ön\nab;cd e";
    const { drafts, skipped } = parsePastedCards(pasted, "HADEETH");
    expect(drafts).toHaveLength(1);
    expect(skipped).toEqual([2, 3]);
  });
});

describe("the Excel import", () => {
  it("reads the rows of a 422 body, and nothing else", () => {
    expect(
      importRowProblems({
        context: {
          errors: [
            { row: 3, errors: [{ field: "contentBack", message: "boş" }] },
            { row: "x" },
          ],
        },
      })
    ).toEqual([{ row: 3, messages: ["boş"] }]);
    expect(importRowProblems(null)).toEqual([]);
  });

  it("accepts only .xlsx or .csv under 5 MB", () => {
    expect(importFileProblem({ name: "kartlar.xlsx", size: 10 })).toBeNull();
    expect(importFileProblem({ name: "kartlar.CSV", size: 10 })).toBeNull();
    expect(importFileProblem({ name: "kartlar.pdf", size: 10 })).toBe("type");
    expect(
      importFileProblem({ name: "kartlar.xlsx", size: 6 * 1024 * 1024 })
    ).toBe("size");
  });
});

describe("cardBackParts", () => {
  it("reads the sîga's name from the meta and the meaning from the back", () => {
    expect(
      cardBackParts({
        contentBack: "yardım eden",
        contentMeta: { siga: "İsm-i fâil" },
      })
    ).toEqual({ name: "İsm-i fâil", meaning: "yardım eden" });
  });

  it("no longer splits a back at its colon: the back is the meaning", () => {
    expect(cardBackParts({ contentBack: "İsm-i fâil: yardım eden" })).toEqual({
      name: null,
      meaning: "İsm-i fâil: yardım eden",
    });
    expect(
      cardBackParts({ contentBack: "kitap", contentMeta: { kok: "ك ت ب" } })
    ).toEqual({ name: null, meaning: "kitap" });
  });
});

describe("the sîga's name on a card", () => {
  const draft = {
    type: "VOCABULARY" as const,
    contentFront: " نَاصِرٌ ",
    siga: " İsm-i fâil ",
    contentBack: " yardım eden ",
  };

  it("goes to contentMeta.siga, the back keeping the meaning alone", () => {
    expect(cardBody(draft)).toEqual({
      type: "VOCABULARY",
      contentFront: "نَاصِرٌ",
      contentBack: "yardım eden",
      contentMeta: { siga: "İsm-i fâil" },
    });
  });

  it("keeps a çekim cell's place when the name changes", () => {
    const cell = { kok: "ن ص ر", kip: "mazi", sayi: "mufred" };
    expect(cardBody(draft, { ...cell, siga: "eski" }).contentMeta).toEqual({
      ...cell,
      siga: "İsm-i fâil",
    });
  });

  it("sends no meta for a card without a name, and clears an emptied one", () => {
    expect("contentMeta" in cardBody({ ...draft, siga: "" })).toBe(false);
    expect(
      cardBody({ ...draft, siga: "" }, { siga: "İsm-i fâil" }).contentMeta
    ).toBeNull();
  });

  it("is read back into the edit form", () => {
    expect(
      cardDraftOf({
        id: "1",
        type: "VOCABULARY",
        contentFront: "نَاصِرٌ",
        contentBack: "yardım eden",
        contentMeta: { siga: "İsm-i fâil" },
      }).siga
    ).toBe("İsm-i fâil");
  });

  it("is the middle of three columns pasted from Excel", () => {
    expect(
      parsePastedCards(
        "نَاصِرٌ\tİsm-i fâil\tyardım eden\nكِتَابٌ\tkitap",
        "VOCABULARY"
      ).drafts
    ).toEqual([
      {
        type: "VOCABULARY",
        contentFront: "نَاصِرٌ",
        siga: "İsm-i fâil",
        contentBack: "yardım eden",
      },
      {
        type: "VOCABULARY",
        contentFront: "كِتَابٌ",
        siga: "",
        contentBack: "kitap",
      },
    ]);
  });
});
