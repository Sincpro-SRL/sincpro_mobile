import type { Aggregates } from "@sincpro/client-framework/react";
import { placeLabelsOf, refusalOf } from "@sincpro/client-framework/records";
import { useEffect, useRef, useState } from "react";

import { issuesOf, nameAmongOthers } from "./words";

/** How several records of one screen are, for their save to be drawn: nothing of who reads them. */
export interface ShownAggregates {
  /** There is something to store in one of them, whichever. */
  dirty: boolean;
  saving: boolean;
  /** Why they cannot be stored yet, and whose it is, in the person's words. */
  blocked?: string;
  /** What the last save left undone and why, in the person's words. */
  why?: string;
  /** They asked to leave, and what was typed would be lost: they are asked first. */
  asks?: "leave";
}

/** What the person does with all of them at once. */
export interface AggregatesGestures {
  save: () => Promise<unknown>;
  discard: () => void;
  /** Without it there is no way back: it is not a screen of its own. */
  leave?: () => void;
  /** What they chose to do with what was typed, or to go on writing. */
  resolve: (choice: "save" | "discard") => void;
  cancel: () => void;
}

/** What is required and empty, or was stored by somebody else meanwhile: nothing travels until then. */
function blockedOf({ pending, missing }: Aggregates): string | undefined {
  const isSeveral = pending.length > 1;
  const changed = pending.find(({ edit }) => edit.conflict);
  if (changed)
    return `${isSeveral ? nameAmongOthers(changed) : "El registro"} cambió. Recarga antes de guardar.`;
  const lacking = missing.flatMap(({ reading, fields }) => {
    const { meta, edit, locale } = reading;
    const labels = placeLabelsOf(meta, fields, edit.values, locale);
    return isSeveral
      ? labels.map((label) => `${label} (${nameAmongOthers(reading)})`)
      : labels;
  });
  return lacking.length > 0 ? `Falta: ${lacking.join(", ")}` : undefined;
}

/** What the last save left: the ones it stored, the one it did not, and why. */
function whyOf({ outcome, pending }: Aggregates): string | undefined {
  if (outcome === null || outcome.isComplete || pending.length === 0) return undefined;
  const { refused, saved } = outcome;
  const failure = refused?.edit.failure ?? outcome.failure;
  const refusedFields = refused === null ? [] : issuesOf(refused);
  const reason =
    refusedFields.length > 0
      ? refusedFields.map(({ label, message }) => `${label}: ${message}`).join(" ")
      : failure == null
        ? "Revisa los cambios e inténtalo de nuevo."
        : refusalOf(failure);
  const names = refused === null ? pending : [refused];
  return [
    saved.length > 0 ? `Se guardó ${saved.map(nameAmongOthers).join(", ")}.` : "",
    `No se guardó ${names.map(nameAmongOthers).join(", ")}: ${reason}`,
  ]
    .join(" ")
    .trim();
}

/**
 * Several records of client-framework on one screen, as the phone draws their save and what a person does
 * with all of them: which are unsaved, in which order they are stored and what was refused is theirs
 * (`useAggregates`); what is asked before losing what was typed is the phone's. `AggregatesScreen` does it
 * by itself; this is for a screen of one's own.
 *
 *     const aggregates = useAggregates({ sale: { … }, invoice: { … } });
 *     const { shown, gestures } = useAggregatesForm(aggregates, { onBack: close });
 *     {shown.dirty ? <Button onPress={gestures.save} title="Guardar todo" /> : null}
 */
export function useAggregatesForm(
  aggregates: Aggregates,
  { onBack }: { onBack?: () => void } = {},
): { shown: ShownAggregates; gestures: AggregatesGestures } {
  const { pending, unsaved, saving, save, discard } = aggregates;
  const [isAsking, setAsking] = useState(false);
  // They asked to leave while it was being stored: they do once it was, if nothing is left unsaved.
  const isLeaving = useRef(false);
  useEffect(() => {
    if (!isLeaving.current || saving) return;
    isLeaving.current = false;
    if (!unsaved) onBack?.();
  });
  const isWaiting = pending.length > 0;
  return {
    shown: {
      dirty: isWaiting,
      saving,
      blocked: blockedOf(aggregates),
      why: whyOf(aggregates),
      asks: isAsking ? "leave" : undefined,
    },
    gestures: {
      save,
      discard,
      leave:
        onBack &&
        (() => {
          if (saving) isLeaving.current = true;
          else if (unsaved) setAsking(true);
          else onBack();
        }),
      resolve: (choice) => {
        setAsking(false);
        if (choice === "save") {
          isLeaving.current = true;
          void save();
          return;
        }
        discard();
        onBack?.();
      },
      cancel: () => setAsking(false),
    },
  };
}
