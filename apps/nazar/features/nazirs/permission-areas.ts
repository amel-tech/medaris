import type { IconName } from "@medaris/ui/mds/icon";

/**
 * The course permissions by what they are about, in the order the dialogs
 * print them: some twenty sentences in one run had to be read one by one. Only the
 * screens section them; the API's catalog stays one flat list, and what is
 * sent keeps the catalog's order.
 */
const COURSE_AREAS = [
  {
    key: "course",
    icon: "book",
    codes: [
      "course.edit",
      "course.settings",
      "course.publish",
      "course.view_unpublished",
    ],
  },
  {
    key: "sessions",
    icon: "calendar",
    codes: [
      "session.manage",
      "session.live_link",
      "session.view_content",
      "week.hide",
    ],
  },
  {
    key: "recordings",
    icon: "video",
    codes: [
      "recording.manage",
      "recording.upload",
      "recording.watch_restricted",
    ],
  },
  {
    key: "students",
    icon: "users",
    codes: [
      "enrollment.decide",
      "enrollment.remove",
      "enrollment.complete",
      "ban.course",
      "ban.lift_course",
    ],
  },
  {
    key: "work",
    icon: "quiz",
    codes: ["question.answer", "submission.read", "exam.prepare"],
  },
  {
    key: "decks",
    icon: "cards",
    codes: ["deck.manage_course", "deck.propose_kosk"],
  },
  {
    key: "team",
    icon: "shield",
    codes: ["course_nazir.assign", "permission_group.define", "user.lookup"],
  },
] as const satisfies ReadonlyArray<{
  key: string;
  icon: IconName;
  codes: readonly string[];
}>;

export type PermissionAreaKey = (typeof COURSE_AREAS)[number]["key"] | "other";

export interface PermissionArea {
  key: PermissionAreaKey;
  icon: IconName;
  codes: string[];
}

/**
 * The catalog's codes under their areas. An area with no code in the catalog
 * is left out, and a code no area knows (one the API added since) comes last
 * under "other", so no permission can go missing from the screen.
 */
export function courseAreas(catalog: readonly string[]): PermissionArea[] {
  const known = new Set<string>(COURSE_AREAS.flatMap((area) => area.codes));
  const areas: PermissionArea[] = COURSE_AREAS.map((area) => ({
    key: area.key,
    icon: area.icon,
    codes: area.codes.filter((code) => catalog.includes(code)),
  }));
  areas.push({
    key: "other",
    icon: "more",
    codes: catalog.filter((code) => !known.has(code)),
  });
  return areas.filter((area) => area.codes.length > 0);
}
