/**
 * The Emsile as a deck: twenty-four cards, each the Arabic of one sîga, the
 * sîga's name and its meaning, three things kept apart. The name goes to the
 * card's `contentMeta` (`siga`, see `meta.ts`), the meaning to its back.
 *
 * The cards follow the Emsile-i Muhtelife with two differences a deck needs:
 * the ism-i zaman and the ism-i mekân are one word (مَنْصَرٌ), which is also the
 * mîmî masdar, so they are one card; the fi'l-i taaccüb is two words, so it is
 * two cards. The names and the meanings are written as the müderris's Emsile
 * deck writes them ("İsm-i fâil", "yardım eden").
 */

import { cekim, type Sarf } from "./sarf";
import type { SigaKip } from "./siga";
import {
  cek,
  edenOf,
  ederOf,
  edilenOf,
  ediyorOf,
  etmecikOf,
  etmeOf,
  type Fiil,
  mastarOf,
  mastarYonelme,
} from "./turkce";

export const EMSILE_KARTLARI = [
  "mazi",
  "muzari",
  "masdar",
  "ismi_fail",
  "ismi_meful",
  "cehdi_mutlak",
  "cehdi_mustagrak",
  "nefyi_hal",
  "nefyi_istikbal",
  "tekidi_nefyi_istikbal",
  "emri_gaib",
  "nehyi_gaib",
  "emri_hazir",
  "nehyi_hazir",
  "ismi_zaman_mekan",
  "ismi_alet",
  "masdar_merre",
  "masdar_nev",
  "ismi_tasgir",
  "ismi_mensub",
  "mubalaga",
  "ismi_tafdil",
  "taaccub_evvel",
  "taaccub_sani",
] as const;
export type EmsileKartId = (typeof EMSILE_KARTLARI)[number];

/** The sîga's name, as the card shows it under the Arabic. */
export const SIGA_ADLARI: Record<EmsileKartId, string> = {
  mazi: "Fiil-i mâzî",
  muzari: "Fiil-i muzâri",
  masdar: "Masdar-ı gayr-i mîmî",
  ismi_fail: "İsm-i fâil",
  ismi_meful: "İsm-i mef'ûl",
  cehdi_mutlak: "Cahd-ı mutlak",
  cehdi_mustagrak: "Cahd-ı müstağrak",
  nefyi_hal: "Nefy-i hâl",
  nefyi_istikbal: "Nefy-i istikbâl",
  tekidi_nefyi_istikbal: "Te'kîd-i nefy-i istikbâl",
  emri_gaib: "Emr-i gâib",
  nehyi_gaib: "Nehy-i gâib",
  emri_hazir: "Emr-i hâzır",
  nehyi_hazir: "Nehy-i hâzır",
  ismi_zaman_mekan: "İsm-i zaman-mekân / masdar-ı mîmî",
  ismi_alet: "İsm-i âlet",
  masdar_merre: "Masdar-ı binâ-i merra",
  masdar_nev: "Masdar-ı binâ-i nev'i",
  ismi_tasgir: "İsm-i tasğîr",
  ismi_mensub: "İsm-i mensûb",
  mubalaga: "Mübâlağa ism-i fâil",
  ismi_tafdil: "İsm-i tafdîl",
  taaccub_evvel: "Fiil-i taaccüb-i evvel",
  taaccub_sani: "Fiil-i taaccüb-i sânî",
};

/** The kip whose çekim gives a card its Arabic: the first sîga of it. */
const KIP: Record<EmsileKartId, SigaKip> = {
  mazi: "mazi",
  muzari: "muzari",
  masdar: "masdar",
  ismi_fail: "ismi_fail",
  ismi_meful: "ismi_meful",
  cehdi_mutlak: "cehdi_mutlak",
  cehdi_mustagrak: "cehdi_mustagrak",
  nefyi_hal: "nefyi_hal",
  nefyi_istikbal: "nefyi_istikbal",
  tekidi_nefyi_istikbal: "tekidi_nefyi_istikbal",
  emri_gaib: "emri_gaib",
  nehyi_gaib: "nehyi_gaib",
  emri_hazir: "emri_hazir",
  nehyi_hazir: "nehyi_hazir",
  ismi_zaman_mekan: "ismi_zaman",
  ismi_alet: "ismi_alet",
  masdar_merre: "masdar_merre",
  masdar_nev: "masdar_nev",
  ismi_tasgir: "ismi_tasgir",
  ismi_mensub: "ismi_mensub",
  mubalaga: "mubalaga",
  ismi_tafdil: "ismi_tafdil",
  taaccub_evvel: "taaccub_evvel",
  taaccub_sani: "taaccub_sani",
};

/** A card's meaning, from the verb's mastar: `yardım etmek` → "yardım eden". */
function anlam(fiil: Fiil, id: EmsileKartId): string {
  switch (id) {
    case "mazi":
      return cek(fiil, "gecmis", "3sg");
    case "muzari":
      // "yardım ediyor / eder": the words before the verb said once.
      return `${ediyorOf(fiil)} / ${ederOf({ ...fiil, on: "" })}`;
    case "masdar":
      return mastarOf(fiil);
    case "ismi_fail":
      return edenOf(fiil);
    case "ismi_meful":
      return edilenOf(fiil);
    case "cehdi_mutlak":
      return cek(fiil, "olumsuzGecmis", "3sg");
    case "cehdi_mustagrak":
      return `henüz ${cek(fiil, "olumsuzGecmis", "3sg")}`;
    case "nefyi_hal":
      return cek(fiil, "olumsuzSimdiki", "3sg");
    case "nefyi_istikbal":
      return cek(fiil, "olumsuzGelecek", "3sg");
    case "tekidi_nefyi_istikbal":
      return `asla ${cek(fiil, "olumsuzGelecek", "3sg")}`;
    case "emri_gaib":
      return cek(fiil, "emir", "3sg");
    case "nehyi_gaib":
      return cek(fiil, "olumsuzEmir", "3sg");
    case "emri_hazir":
      return cek(fiil, "emir", "2sg");
    case "nehyi_hazir":
      return cek(fiil, "olumsuzEmir", "2sg");
    case "ismi_zaman_mekan":
      return `${etmeOf(fiil)} zamanı / yeri`;
    case "ismi_alet":
      return `${etmeOf(fiil)} aleti`;
    case "masdar_merre":
      return `bir kere ${mastarOf(fiil)}`;
    case "masdar_nev":
      return `bir türlü ${mastarOf(fiil)}`;
    case "ismi_tasgir":
      return etmecikOf(fiil);
    case "ismi_mensub":
      return `${mastarYonelme(fiil)} mensup`;
    case "mubalaga":
      return `mübalağalı ${edenOf(fiil)}`;
    case "ismi_tafdil":
      return `daha / en çok ${edenOf(fiil)}`;
    case "taaccub_evvel":
    case "taaccub_sani":
      return `ne acayip ${cek(fiil, "gecmis", "3sg")}`;
  }
}

export interface EmsileKarti {
  id: EmsileKartId;
  /** 1 to 24. */
  sira: number;
  /** The front: the sîga, fully vowelled. */
  arabic: string;
  /** The sîga's name: `contentMeta.siga`. */
  siga: string;
  /** The back; empty when no mastar was given, for the müderris to write. */
  anlam: string;
  /** The engine is not sure of the Arabic (a masdar, an âlet): check it. */
  taslak: boolean;
}

/** The twenty-four cards of a root, in the Emsile's order. */
export function emsileKartlari(sarf: Sarf): EmsileKarti[] {
  return EMSILE_KARTLARI.map((id, i) => {
    const head =
      cekim(sarf, KIP[id])?.hucreler.find((hucre) => hucre !== null) ?? null;
    return {
      id,
      sira: i + 1,
      arabic: head?.arabic ?? "",
      siga: SIGA_ADLARI[id],
      anlam: sarf.fiil ? anlam(sarf.fiil, id) : "",
      taslak: head?.taslak ?? false,
    };
  });
}

/** What an Emsile card carries in `contentMeta`: its name, its root and bâb. */
export interface EmsileMeta {
  siga: string;
  kok: string;
  bab: string;
  emsile: EmsileKartId;
}

export const emsileMeta = (sarf: Sarf, kart: EmsileKarti): EmsileMeta => ({
  siga: kart.siga,
  kok: sarf.kok,
  bab: sarf.bab,
  emsile: kart.id,
});
