import { describe, expect, it } from "vitest";
import {
  EMSILE_KARTLARI,
  emsileKartlari,
  emsileMeta,
  readSarf,
  readSiga,
  sigaAdi,
  withSigaAdi,
} from "../src";

const nfc = (text: string) => text.normalize("NFC");

/**
 * The Emsile deck of نَصَرَ as the müderris wrote it by hand on dev: the
 * Arabic, the sîga's name, the meaning. The generator must give the same.
 */
const NASARA: [string, string, string][] = [
  ["نَصَرَ", "Fiil-i mâzî", "yardım etti"],
  ["يَنْصُرُ", "Fiil-i muzâri", "yardım ediyor / eder"],
  ["نَصْرًا", "Masdar-ı gayr-i mîmî", "yardım etmek"],
  ["نَاصِرٌ", "İsm-i fâil", "yardım eden"],
  ["مَنْصُورٌ", "İsm-i mef'ûl", "yardım edilen"],
  ["لَمْ يَنْصُرْ", "Cahd-ı mutlak", "yardım etmedi"],
  ["لَمَّا يَنْصُرْ", "Cahd-ı müstağrak", "henüz yardım etmedi"],
  ["مَا يَنْصُرُ", "Nefy-i hâl", "yardım etmiyor"],
  ["لَا يَنْصُرُ", "Nefy-i istikbâl", "yardım etmeyecek"],
  ["لَنْ يَنْصُرَ", "Te'kîd-i nefy-i istikbâl", "asla yardım etmeyecek"],
  ["لِيَنْصُرْ", "Emr-i gâib", "yardım etsin"],
  ["لَا يَنْصُرْ", "Nehy-i gâib", "yardım etmesin"],
  ["اُنْصُرْ", "Emr-i hâzır", "yardım et"],
  ["لَا تَنْصُرْ", "Nehy-i hâzır", "yardım etme"],
  ["مَنْصَرٌ", "İsm-i zaman-mekân / masdar-ı mîmî", "yardım etme zamanı / yeri"],
  ["مِنْصَرٌ", "İsm-i âlet", "yardım etme aleti"],
  ["نَصْرَةً", "Masdar-ı binâ-i merra", "bir kere yardım etmek"],
  ["نِصْرَةً", "Masdar-ı binâ-i nev'i", "bir türlü yardım etmek"],
  ["نُصَيْرٌ", "İsm-i tasğîr", "yardım etmecik"],
  ["نَصْرِيٌّ", "İsm-i mensûb", "yardım etmeye mensup"],
  ["نَصَّارٌ", "Mübâlağa ism-i fâil", "mübalağalı yardım eden"],
  ["أَنْصَرُ", "İsm-i tafdîl", "daha / en çok yardım eden"],
  ["مَا أَنْصَرَهُ", "Fiil-i taaccüb-i evvel", "ne acayip yardım etti"],
  ["أَنْصِرْ بِهِ", "Fiil-i taaccüb-i sânî", "ne acayip yardım etti"],
];

const nasara = () => {
  const sarf = readSarf({
    root: "نَصَرَ",
    bab: "nasara",
    mastar: "yardım etmek",
  });
  if (!sarf) throw new Error("no sarf for نصر");
  return sarf;
};

describe("emsileKartlari", () => {
  it("gives the twenty-four cards of نَصَرَ as the Emsile deck writes them", () => {
    const kartlar = emsileKartlari(nasara());
    expect(kartlar).toHaveLength(24);
    expect(kartlar.map((k) => [nfc(k.arabic), k.siga, k.anlam])).toEqual(
      NASARA.map(([ar, siga, anlam]) => [nfc(ar), siga, anlam])
    );
    expect(kartlar.map((k) => k.sira)).toEqual(
      Array.from({ length: 24 }, (_, i) => i + 1)
    );
  });

  it("makes the zaman-mekân one card and the taaccüb two", () => {
    expect(EMSILE_KARTLARI).toContain("ismi_zaman_mekan");
    expect(EMSILE_KARTLARI).not.toContain("ismi_zaman");
    expect(EMSILE_KARTLARI.slice(-2)).toEqual([
      "taaccub_evvel",
      "taaccub_sani",
    ]);
  });

  it("turns the meanings with another verb", () => {
    const sarf = readSarf({ root: "ك ت ب", bab: "nasara", mastar: "yazmak" });
    if (!sarf) throw new Error("no sarf for كتب");
    const anlam = Object.fromEntries(
      emsileKartlari(sarf).map((k) => [k.id, k.anlam])
    );
    expect(anlam.ismi_fail).toBe("yazan");
    expect(anlam.ismi_meful).toBe("yazılan");
    expect(anlam.muzari).toBe("yazıyor / yazar");
    expect(anlam.ismi_alet).toBe("yazma aleti");
    expect(anlam.ismi_tasgir).toBe("yazmacık");
    expect(anlam.mubalaga).toBe("mübalağalı yazan");
  });

  it("leaves the meanings empty with no mastar, the names kept", () => {
    const sarf = readSarf({ root: "ن ص ر", bab: "nasara" });
    if (!sarf) throw new Error("no sarf");
    const kartlar = emsileKartlari(sarf);
    expect(kartlar.every((k) => k.anlam === "")).toBe(true);
    expect(kartlar[3]?.siga).toBe("İsm-i fâil");
  });

  it("writes a meta that names the sîga and is not a çekim cell", () => {
    const sarf = nasara();
    const kart = emsileKartlari(sarf)[3];
    if (!kart) throw new Error("no card");
    const meta = emsileMeta(sarf, kart);
    expect(meta).toEqual({
      siga: "İsm-i fâil",
      kok: "ن ص ر",
      bab: "nasara",
      emsile: "ismi_fail",
    });
    expect(sigaAdi(meta)).toBe("İsm-i fâil");
    expect(readSiga(meta)).toBeNull();
  });
});

describe("the sîga name in contentMeta", () => {
  it("reads a name, and nothing from a card without one", () => {
    expect(sigaAdi({ siga: "  İsm-i fâil " })).toBe("İsm-i fâil");
    expect(sigaAdi({ siga: "  " })).toBeNull();
    expect(sigaAdi({ kok: "ن ص ر" })).toBeNull();
    expect(sigaAdi(null)).toBeNull();
    expect(sigaAdi(undefined)).toBeNull();
  });

  it("sets a name and keeps the rest of the meta", () => {
    const cell = {
      kok: "ن ص ر",
      bab: "nasara",
      kip: "mazi",
      sahis: "gaib",
      cinsiyet: "muzekker",
      sayi: "mufred",
    };
    expect(withSigaAdi(cell, "Fiil-i mâzî")).toEqual({
      ...cell,
      siga: "Fiil-i mâzî",
    });
    expect(withSigaAdi({ ...cell, siga: "x" }, "")).toEqual(cell);
  });

  it("gives no meta to a card that had none and gets no name", () => {
    expect(withSigaAdi(null, "")).toBeNull();
    expect(withSigaAdi(undefined, " ")).toBeNull();
    expect(withSigaAdi({ siga: "İsm-i fâil" }, "")).toBeNull();
    expect(withSigaAdi(null, "İsm-i fâil")).toEqual({ siga: "İsm-i fâil" });
  });
});
