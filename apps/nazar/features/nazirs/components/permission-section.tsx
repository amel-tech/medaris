"use client";

import { Button } from "@medaris/ui/mds/button";
import { Checkbox } from "@medaris/ui/mds/checkbox";
import { Icon } from "@medaris/ui/mds/icon";
import { useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import type { PermissionArea } from "../permission-areas";

interface BoxRules {
  /** the sentence for a code */
  labelOf: (code: string) => string;
  ticked: (code: string) => boolean;
  /** ticked and not changeable here */
  locked?: (code: string) => boolean;
  disabled: (code: string) => boolean;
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
  lockedNote,
  onToggle,
}: BoxRules & { codes: readonly string[] }) {
  return (
    <div className="grid gap-x-grid gap-y-3 md:grid-cols-2">
      {codes.map((code) => {
        const fixed = locked?.(code) ?? false;
        return (
          <Checkbox
            key={code}
            label={labelOf(code)}
            description={fixed ? lockedNote : undefined}
            checked={ticked(code)}
            disabled={fixed || disabled(code)}
            onCheckedChange={(on) => onToggle([code], on)}
          />
        );
      })}
    </div>
  );
}
