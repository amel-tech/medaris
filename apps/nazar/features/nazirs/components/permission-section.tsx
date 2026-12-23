"use client";

import { Button } from "@medaris/ui/mds/button";
import { Checkbox } from "@medaris/ui/mds/checkbox";
import { Icon } from "@medaris/ui/mds/icon";
import { Tooltip } from "@medaris/ui/mds/tooltip";
import { useTranslations } from "next-intl";
import { Fragment, type ReactNode, useId } from "react";
import type { PermissionArea } from "../permission-areas";

interface BoxRules {
  /** the sentence for a code */
  labelOf: (code: string) => string;
  ticked: (code: string) => boolean;
  /** ticked and not changeable here */
  locked?: (code: string) => boolean;
  disabled: (code: string) => boolean;
  /**
   * why a box the caller cannot give is off: it shows as a tooltip on the
   * box and its label, and is read out with it. Only the course nazir dialog
   * gives one; a box that is locked or off for another reason has none.
   */
  deniedNote?: (code: string) => string | undefined;
  lockedNote?: string;
  /** one box, or every open box of an area at once */
  onToggle: (codes: readonly string[], on: boolean) => void;
}

/**
 * One section of the permission dictionary ("Medrese", "Medrese dersleri") as
 * checkboxes in two columns, which nazir 06, 16 and "Ders nazırları" share. A
 * code the caller may not give is off, as is one the dialog locks (a group's
 * permission comes ticked, with a line that says where it comes from). With
 * `areas` the boxes come in cards by what they are about.
 */
export function PermissionSection({
  title,
  codes,
  areas,
  children,
  ...rules
}: BoxRules & {
  title: string;
  codes: readonly string[];
  /** the same codes under their areas; without it they are one run */
  areas?: readonly PermissionArea[];
  /** what goes between the title and the boxes ("Hangi derslerde") */
  children?: ReactNode;
}) {
  return (
    <fieldset className="flex min-inline-0 flex-col gap-3 border-0 p-0">
      <legend className="mds-label pbe-3">{title}</legend>
      {children}
      {areas ? (
        areas.map((area) => <AreaCard key={area.key} area={area} {...rules} />)
      ) : (
        <Boxes codes={codes} {...rules} />
      )}
    </fieldset>
  );
}

/**
 * One area: its name, how many of its permissions are ticked, and a button
 * that ticks or unticks the boxes the caller may change. A locked box and one
 * that is off are never touched by it.
 */
function AreaCard({ area, ...rules }: BoxRules & { area: PermissionArea }) {
  const t = useTranslations("nazar.PermissionAreas");
  const titleId = useId();
  const { codes } = area;
  const name = t(`names.${area.key}`);
  const open = codes.filter(
    (code) => !(rules.locked?.(code) || rules.disabled(code))
  );
  const all = open.length > 0 && open.every((code) => rules.ticked(code));
  return (
    <fieldset
      aria-labelledby={titleId}
      className="flex min-inline-0 flex-col gap-3 rounded-control border border-neutral-subtle p-4"
      data-testid={`permission-area-${area.key}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Icon name={area.icon} size="md" />
        <span
          className="mds-body-sm font-semibold text-neutral-default"
          id={titleId}
        >
          {name}
        </span>
        <span className="mds-caption grow">
          {t("count", {
            ticked: codes.filter((code) => rules.ticked(code)).length,
            total: codes.length,
          })}
        </span>
        {codes.length > 1 ? (
          <Button
            variant="ghost"
            size="small"
            className="ms-auto"
            disabled={open.length === 0}
            aria-label={t(all ? "clearLabel" : "allLabel", { area: name })}
            onClick={() => rules.onToggle(open, !all)}
          >
            {t(all ? "clear" : "all")}
          </Button>
        ) : null}
      </div>
      <Boxes codes={codes} {...rules} />
    </fieldset>
  );
}

function Boxes({
  codes,
  labelOf,
  ticked,
  locked,
  disabled,
  deniedNote,
  lockedNote,
  onToggle,
}: BoxRules & { codes: readonly string[] }) {
  return (
    <div className="grid gap-x-grid gap-y-3 md:grid-cols-2">
      {codes.map((code) => {
        const fixed = locked?.(code) ?? false;
        const box = (
          <Checkbox
            label={labelOf(code)}
            description={fixed ? lockedNote : undefined}
            checked={ticked(code)}
            disabled={fixed || disabled(code)}
            onCheckedChange={(on) => onToggle([code], on)}
          />
        );
        const note = fixed ? undefined : deniedNote?.(code);
        return note ? (
          <DeniedBox key={code} note={note}>
            {box}
          </DeniedBox>
        ) : (
          <Fragment key={code}>{box}</Fragment>
        );
      })}
    </div>
  );
}

/**
 * A box the caller may not give, drawn off with its reason on hover or
 * focus. The disabled input takes no focus and no pointer, so the trigger is
 * a focusable wrapper around the whole label, and the reason is read through
 * `aria-describedby` from text that is always in the page. The wrapper has no
 * role of its own: the box inside it is the control, and it keeps its name.
 */
function DeniedBox({ note, children }: { note: string; children: ReactNode }) {
  const noteId = useId();
  const stop = (
    <span
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the disabled checkbox inside cannot take focus, so this wrapper is the one stop from which a keyboard reaches the reason
      tabIndex={0}
      aria-describedby={noteId}
      data-denied=""
      className="flex min-inline-0 rounded-tag focus-visible:[box-shadow:var(--ring-focus)] focus-visible:[outline:var(--ring-focus-outline)] focus-visible:[outline-offset:var(--ring-focus-offset)]"
    >
      {children}
      <span id={noteId} className="mds-visually-hidden">
        {note}
      </span>
    </span>
  );
  return (
    <Tooltip label={note} hoverable={false}>
      {stop}
    </Tooltip>
  );
}
