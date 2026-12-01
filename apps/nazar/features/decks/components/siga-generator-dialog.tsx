"use client";

import {
  BAB_KEYS,
  BABS,
  type BabKey,
  readRoot,
  type SigaMeta,
} from "@medaris/sarf";
import { Alert } from "@medaris/ui/mds/alert";
import { Button } from "@medaris/ui/mds/button";
import { Checkbox } from "@medaris/ui/mds/checkbox";
import { Dialog, DialogClose } from "@medaris/ui/mds/dialog";
import { Field } from "@medaris/ui/mds/field";
import { Input } from "@medaris/ui/mds/input";
import { Select } from "@medaris/ui/mds/select";
import { useToaster } from "@medaris/ui/mds/toast";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState, useTransition } from "react";
import type { Messages } from "~/lib/i18n/messages";
import { handleUnauthenticated } from "~/lib/unauthenticated";
import { createCards } from "../actions";
import { type CardType, deckErrorKey, FACE_MAX, FACE_MIN } from "../decks";
import {
  SIGA_GROUPS,
  type SigaFormDraft,
  type SigaGroup,
  sigaCardBodies,
  sigaDraftProblems,
  sigaFormDrafts,
} from "../siga";

/** A çekim draft's place as the preview names it: "Gâib · müfred", "Mütekellim · vahde". */
const sigaLabel = (words: Messages, meta: SigaMeta): string => {
  const row =
    meta.sahis === "mutekellim"
      ? "mutekellim"
      : meta.sahis === "gaib"
        ? meta.cinsiyet === "muennes"
          ? "gaibe"
          : "gaib"
        : meta.cinsiyet === "muennes"
          ? "muhataba"
          : "muhatab";
  const number =
    meta.sahis === "mutekellim"
      ? meta.sayi === "mufred"
        ? "vahde"
        : "maalgayr"
      : meta.sayi;
  return `${words(`Decks.siga.${row}`)} · ${words(`Decks.siga.${number}`)}`;
};

/** The box's label: "Emsile-i Muhtelife (24 sîga)", "Emsile-i Muttarıde". */
const GROUP_LABEL: Record<SigaGroup, string> = {
  muhtelife: "Decks.siga.groupMuhtelife",
  muttaride: "Decks.siga.groupMuttaride",
};

/**
 * The preview's parts: the Muhtelife, then the Muttarıde's two çekim, each
 * under its own heading.
 */
const PREVIEW_PARTS: readonly {
  group: SigaGroup;
  kip: "mazi" | "muzari" | null;
  title: string;
}[] = [
  { group: "muhtelife", kip: null, title: "Decks.siga.muhtelifeTitle" },
  { group: "muttaride", kip: "mazi", title: "Decks.siga.muttarideMazi" },
  { group: "muttaride", kip: "muzari", title: "Decks.siga.muttarideMuzari" },
];

/**
 * "Sîgaları üret": the müderris types a word (نَصَرَ) and picks its bâb, and
 * the formula drafts every sîga of it as a card. Two choices: the Emsile-i
 * Muhtelife's twenty-four, each the Arabic, the sîga's name and the meaning;
 * the Emsile-i Muttarıde, the fourteen of the mâzî and the fourteen of the
 * muzâri. The müderris corrects any field and saves
 * them all through the endpoint "Kart ekle" uses. The sîga's name goes to
 * `contentMeta.siga`, the meaning alone to the back; a çekim cell keeps its
 * place in `contentMeta`, so tedris-web can lay the deck out as a table.
 */
export function SigaGeneratorDialog({
  deckId,
  cardType,
  onClose,
}: {
  deckId: string;
  cardType: CardType;
  onClose: () => void;
}) {
  const t = useTranslations("nazar");
  const words = t as unknown as Messages;
  const router = useRouter();
  const { notify } = useToaster();
  const [pending, startTransition] = useTransition();
  const [root, setRoot] = useState("");
  const [bab, setBab] = useState<BabKey>("nasara");
  const [groups, setGroups] = useState<SigaGroup[]>(["muhtelife"]);
  const [mastar, setMastar] = useState("");
  const [maziMeaning, setMaziMeaning] = useState("");
  const [muzariMeaning, setMuzariMeaning] = useState("");
  const [drafts, setDrafts] = useState<SigaFormDraft[] | null>(null);
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const groupsErrorId = useId();

  const rootRead = readRoot(root);
  const rootProblem = "problem" in rootRead ? rootRead.problem : null;
  const groupsMissing = sent && groups.length === 0;
  const draftProblems = drafts ? sigaDraftProblems(drafts) : [];
  const lengthError = (index: number, face: string): string | undefined => {
    if (!sent || !draftProblems.includes(index)) return undefined;
    const length = face.trim().length;
    return length < FACE_MIN || length > FACE_MAX
      ? words("Decks.lengthError", { min: FACE_MIN, max: FACE_MAX })
      : undefined;
  };

  const toggleGroup = (group: SigaGroup, on: boolean) =>
    setGroups((was) =>
      on
        ? SIGA_GROUPS.filter((g) => g === group || was.includes(g))
        : was.filter((g) => g !== group)
    );

  const preview = () => {
    setSent(true);
    if (rootProblem || groups.length === 0) return;
    setDrafts(
      sigaFormDrafts({
        root,
        bab,
        groups,
        mastar,
        maziMeaning,
        muzariMeaning,
      }) ?? []
    );
    setSent(false);
  };

  const save = () => {
    if (!drafts || pending) return;
    setSent(true);
    setFailure(null);
    if (draftProblems.length > 0) return;
    startTransition(async () => {
      const outcome = await createCards(
        deckId,
        sigaCardBodies(drafts, cardType)
      );
      if (handleUnauthenticated(outcome)) return;
      if (!outcome.success) {
        setFailure(words(`Decks.${deckErrorKey(outcome.code)}`));
        return;
      }
      notify({
        tone: "success",
        title: words("Decks.siga.saved", { count: outcome.data.count }),
      });
      onClose();
      router.refresh();
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (drafts) save();
    else preview();
  };

  const edit = (index: number, change: Partial<SigaFormDraft>) =>
    setDrafts((was) =>
      was ? was.map((d, i) => (i === index ? { ...d, ...change } : d)) : was
    );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        // A save in flight finishes here: closing now would let its answer
        // close whatever the page opened next, or fail where nobody sees it.
        if (!next && !pending) onClose();
      }}
      dismissible={!pending}
      form
      onSubmit={submit}
      size="md"
      title={words("Decks.siga.title")}
      footer={
        drafts ? (
          <>
            <Button
              variant="outline"
              type="button"
              disabled={pending}
              onClick={() => {
                setDrafts(null);
                setSent(false);
                setFailure(null);
              }}
            >
              {words("Decks.siga.back")}
            </Button>
            <Button type="submit" loading={pending}>
              {words("Decks.siga.save", { count: drafts.length })}
            </Button>
          </>
        ) : (
          <>
            <DialogClose>{words("Decks.cancel")}</DialogClose>
            <Button type="submit">{words("Decks.siga.preview")}</Button>
          </>
        )
      }
    >
      {drafts ? (
        <div className="flex flex-col gap-5">
          <p className="mds-body-sm">{words("Decks.siga.previewHint")}</p>
          {PREVIEW_PARTS.filter((part) => groups.includes(part.group)).map(
            ({ group, kip, title }) => (
              <section key={title} className="flex flex-col gap-3">
                <h3 className="mds-h4">{words(title)}</h3>
                <ol className="m-0 flex list-none flex-col gap-3 p-0">
                  {drafts.map((draft, index) =>
                    draft.group === group &&
                    (kip === null || draft.cell?.kip === kip) ? (
                      <li key={draft.key}>
                        {draft.cell ? (
                          // A çekim cell: its place labels both faces. The
                          // legend floats, so it is a grid item like the rest
                          // rather than a legend drawn on the border.
                          <fieldset className="m-0 grid min-inline-0 grid-cols-[9rem_minmax(0,1fr)_minmax(0,2fr)] items-start gap-3 border-0 p-0 max-md:grid-cols-1">
                            <legend className="mds-label float-start pbs-2 max-md:pbs-0">
                              {sigaLabel(words, draft.cell)}
                            </legend>
                            <ArabicField
                              words={words}
                              value={draft.contentFront}
                              error={lengthError(index, draft.contentFront)}
                              onChange={(contentFront) =>
                                edit(index, { contentFront })
                              }
                            />
                            <Field
                              label={words("Decks.siga.meaning")}
                              error={lengthError(index, draft.contentBack)}
                            >
                              <Input
                                value={draft.contentBack}
                                onChange={(event) =>
                                  edit(index, {
                                    contentBack: event.target.value,
                                  })
                                }
                              />
                            </Field>
                          </fieldset>
                        ) : (
                          // An Emsile card: the Arabic, the sîga's name and
                          // the meaning, in the order the card shows them.
                          <fieldset className="m-0 grid min-inline-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] items-start gap-3 border-0 p-0 max-md:grid-cols-1">
                            <legend className="sr-only">{draft.siga}</legend>
                            <ArabicField
                              words={words}
                              value={draft.contentFront}
                              error={lengthError(index, draft.contentFront)}
                              onChange={(contentFront) =>
                                edit(index, { contentFront })
                              }
                            />
                            <Field label={words("Decks.siga.sigaName")}>
                              <Input
                                value={draft.siga}
                                onChange={(event) =>
                                  edit(index, { siga: event.target.value })
                                }
                              />
                            </Field>
                            <Field
                              label={words("Decks.siga.meaning")}
                              error={lengthError(index, draft.contentBack)}
                            >
                              <Input
                                value={draft.contentBack}
                                onChange={(event) =>
                                  edit(index, {
                                    contentBack: event.target.value,
                                  })
                                }
                              />
                            </Field>
                          </fieldset>
                        )}
                      </li>
                    ) : null
                  )}
                </ol>
              </section>
            )
          )}
          {failure ? <Alert tone="error">{failure}</Alert> : null}
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <p className="mds-body-sm">{words("Decks.siga.scope")}</p>
          <Field
            label={words("Decks.siga.root")}
            help={words("Decks.siga.rootHelp")}
            error={
              sent && rootProblem
                ? words(
                    `Decks.siga.root${rootProblem[0].toUpperCase()}${rootProblem.slice(1)}`
                  )
                : undefined
            }
            required
          >
            <Input
              name="root"
              lang="ar"
              dir="rtl"
              className="font-arabic"
              autoComplete="off"
              value={root}
              onChange={(event) => setRoot(event.target.value)}
            />
          </Field>
          <Field
            label={words("Decks.siga.bab")}
            help={
              <span className="mds-arabic" lang="ar" dir="rtl">
                {BABS[bab].name}
              </span>
            }
            required
          >
            <Select
              options={BAB_KEYS.map((key) => ({
                value: key,
                label: BABS[key].latin,
              }))}
              value={bab}
              onChange={(value) => value && setBab(value as BabKey)}
            />
          </Field>
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mds-label pbe-2">
              {words("Decks.siga.kips")}
            </legend>
            {SIGA_GROUPS.map((group) => (
              <Checkbox
                key={group}
                label={words(GROUP_LABEL[group])}
                aria-invalid={groupsMissing || undefined}
                aria-describedby={groupsMissing ? groupsErrorId : undefined}
                checked={groups.includes(group)}
                onCheckedChange={(on) => toggleGroup(group, on)}
              />
            ))}
            {groupsMissing ? (
              <p className="mds-error" id={groupsErrorId}>
                {words("Decks.siga.kipsRequired")}
              </p>
            ) : null}
          </fieldset>
          {groups.includes("muhtelife") ? (
            <Field
              label={words("Decks.siga.mastar")}
              help={words("Decks.siga.mastarHelp")}
            >
              <Input
                name="mastar"
                autoComplete="off"
                value={mastar}
                onChange={(event) => setMastar(event.target.value)}
              />
            </Field>
          ) : null}
          {groups.includes("muttaride") ? (
            <>
              <Field
                label={words("Decks.siga.maziMeaning")}
                help={words("Decks.siga.maziMeaningHelp")}
              >
                <Input
                  name="maziMeaning"
                  value={maziMeaning}
                  onChange={(event) => setMaziMeaning(event.target.value)}
                />
              </Field>
              <Field
                label={words("Decks.siga.muzariMeaning")}
                help={words("Decks.siga.muzariMeaningHelp")}
              >
                <Input
                  name="muzariMeaning"
                  value={muzariMeaning}
                  onChange={(event) => setMuzariMeaning(event.target.value)}
                />
              </Field>
            </>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

/** A draft's Arabic, right to left in the Arabic face. */
function ArabicField({
  words,
  value,
  error,
  onChange,
}: {
  words: Messages;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={words("Decks.siga.front")} error={error}>
      <Input
        lang="ar"
        dir="rtl"
        className="font-arabic text-[length:var(--fs-arabic-min)]"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
