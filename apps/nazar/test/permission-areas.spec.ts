import { resources } from "@medaris/i18n";
import { describe, expect, it } from "vitest";
import { courseAreas } from "~/features/nazirs/permission-areas";

describe("courseAreas", () => {
  it("keeps every code of the catalog, each once", () => {
    const catalog = ["deck.manage_course", "course.edit", "week.hide"];
    const areas = courseAreas(catalog);
    expect(areas.map((area) => area.key)).toEqual([
      "course",
      "sessions",
      "decks",
    ]);
    expect(areas.flatMap((area) => area.codes).sort()).toEqual(
      [...catalog].sort()
    );
  });

  it("puts a code it does not know last, under 'other', never out of sight", () => {
    const areas = courseAreas(["brand.new", "course.edit"]);
    expect(areas.at(-1)).toMatchObject({ key: "other", codes: ["brand.new"] });
  });

  it("has a name for every area in every language", () => {
    const keys = courseAreas([
      "course.edit",
      "session.manage",
      "recording.manage",
      "ban.course",
      "exam.prepare",
      "deck.manage_course",
      "user.lookup",
      "brand.new",
    ]).map((area) => area.key);
    for (const locale of ["tr", "en", "ar"] as const) {
      expect(
        Object.keys(resources[locale].nazar.PermissionAreas.names)
      ).toEqual(keys);
    }
  });
});
