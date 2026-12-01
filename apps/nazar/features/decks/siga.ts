/**
 * "Sîgaları üret" as rules: the drafts a word gives and what they must pass
 * before they are saved. The sîgas themselves come from `@medaris/sarf`, the
 * engine nazar-web and tedris-web share; this is only what belongs to a
 * deck's card.
 */

import {
  type BabKey,
  emsileKartlari,
  emsileMeta,
  generateSigas,
  readSarf,
  type SigaMeta,
  withSigaAdi,
} from "@medaris/sarf";
import type { CardBody } from "./actions";
import { type CardType, FACE_MAX, FACE_MIN } from "./decks";

/**
 * What the dialog can draft: the Emsile-i Muhtelife (the 24 sîgas of one
 * word) and the Emsile-i Muttarıde (the mâzî and the muzâri conjugated, 14
 * sîgas each).
 */
export type SigaGroup = "muhtelife" | "muttaride";

export const SIGA_GROUPS: readonly SigaGroup[] = ["muhtelife", "muttaride"];

/**
 * One card as the müderris sees it before saving: the Arabic, the sîga's name
 * (an Emsile card's; a çekim cell is named by its place instead and has none)
 * and the meaning, each one its own field.
 */
export interface SigaFormDraft {
  group: SigaGroup;
  /** Unique within the drafts, for the list. */
  key: string;
  contentFront: string;
  siga: string;
  contentBack: string;
  /** The çekim cell's place, for its label; null for an Emsile card. */
  cell: SigaMeta | null;
  contentMeta: Record<string, unknown>;
}

export interface SigaDraftRequest {
  /** The word as typed: `نَصَرَ` or `ن ص ر`. */
  root: string;
  bab: BabKey;
  groups: readonly SigaGroup[];
  /** `yardım etmek`: the Emsile's meanings are built from it. */
  mastar: string;
  maziMeaning: string;
  muzariMeaning: string;
}

/**
 * The drafts a word gives, the Muhtelife first and then the Muttarıde (the
 * mâzî's çekim, then the muzâri's), as each was asked for. Null when the word
 * cannot be conjugated.
 */
export function sigaFormDrafts(
  request: SigaDraftRequest
): SigaFormDraft[] | null {
  const sarf = readSarf({
    root: request.root,
    bab: request.bab,
    mastar: request.mastar.trim() || undefined,
  });
  if (!sarf) return null;
  const drafts: SigaFormDraft[] = [];
  if (request.groups.includes("muhtelife")) {
    for (const kart of emsileKartlari(sarf)) {
      drafts.push({
        group: "muhtelife",
        key: `emsile-${kart.id}`,
        contentFront: kart.arabic,
        siga: kart.siga,
        contentBack: kart.anlam,
        cell: null,
        contentMeta: { ...emsileMeta(sarf, kart) },
      });
    }
  }
  if (request.groups.includes("muttaride")) {
    const cekim =
      generateSigas({
        root: request.root,
        bab: request.bab,
        kips: ["mazi", "muzari"],
        maziMeaning: request.maziMeaning,
        muzariMeaning: request.muzariMeaning,
      }) ?? [];
    for (const draft of cekim) {
      const m = draft.contentMeta;
      drafts.push({
        group: "muttaride",
        key: `${m.kip}-${m.sahis}-${m.cinsiyet}-${m.sayi}`,
        contentFront: draft.contentFront,
        siga: "",
        contentBack: draft.contentBack,
        cell: m,
        contentMeta: { ...m },
      });
    }
  }
  return drafts;
}

/** The drafts as `POST …/cards` takes them, the sîga's name in the meta. */
export const sigaCardBodies = (
  drafts: readonly SigaFormDraft[],
  type: CardType
): CardBody[] =>
  drafts.map((draft) => ({
    type,
    contentFront: draft.contentFront.trim(),
    contentBack: draft.contentBack.trim(),
    contentMeta: withSigaAdi(draft.contentMeta, draft.siga) ?? undefined,
  }));

/** A draft's two faces; the sîga's name and meta are not checked here. */
interface Faces {
  contentFront: string;
  contentBack: string;
}

/**
 * The drafts the müderris left too short or too long, by index: both faces are
 * 3 to 5000 characters, as on "Kart ekle". An emptied back (no meaning was
 * typed) is one of them.
 */
export function sigaDraftProblems(drafts: readonly Faces[]): number[] {
  const bad = (face: string) => {
    const length = face.trim().length;
    return length < FACE_MIN || length > FACE_MAX;
  };
  return drafts.flatMap((draft, i) =>
    bad(draft.contentFront) || bad(draft.contentBack) ? [i] : []
  );
}
