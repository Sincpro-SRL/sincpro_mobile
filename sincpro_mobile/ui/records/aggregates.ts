import {
  aggregateNameOf,
  type Aggregates,
  missingOfAggregates,
  refusalOfAggregates,
} from "@sincpro/client-framework/react";
import { useEffect, useRef, useState } from "react";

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
function blockedOf(aggregates: Aggregates): string | undefined {
  const { pending } = aggregates;
  const changed = pending.find(({ edit }) => edit.conflict);
  if (changed)
    return `${pending.length > 1 ? aggregateNameOf(changed) : "El registro"} cambió. Recarga antes de guardar.`;
  const missing = missingOfAggregates(aggregates);
  return missing.length > 0 ? `Falta: ${missing.join(", ")}` : undefined;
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
      why: refusalOfAggregates(aggregates) ?? undefined,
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
