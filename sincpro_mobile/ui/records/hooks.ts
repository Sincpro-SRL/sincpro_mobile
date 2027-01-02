import {
  type Collection,
  type Editing,
  type ListSelection,
  type RecordReading,
  useStored,
} from "@sincpro/client-framework/react";
import {
  explain,
  fieldNameOf,
  placeLabelsOf,
  recordKeyOf,
} from "@sincpro/client-framework/records";
import type { CriteriaFor, Resource } from "@sincpro/criteria";
import { useReading } from "@sincpro/criteria-react";
import {
  type RecordBatch,
  type RecordIssue,
  type RecordKey,
  RecordSelection,
  type RecordSession,
  recordTrail,
} from "@sincpro/mobile/records";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { RecordGestures, ShownRecord } from "./RecordView";

/** The rows a list draws, whoever brought them: a resource of this library (`useListing`), or a
 *  collection of client-framework (`useCollectionListing`). */
export interface ListedRows<T extends object, K extends RecordKey> {
  rows: readonly T[];
  status: "idle" | "loading" | "loadingMore" | "ready" | "failed";
  hasMore: boolean;
  /** What was asked and nobody could answer: the list says that its results are wider. */
  dropped: readonly unknown[];
  /** Why it could not be read, in the person's words. Without them, the phone says its own. */
  why?: string;
  more: () => unknown;
  /** Answers once it was read again: the gesture that pulls the list down lets go of it then. */
  reload: () => Promise<void>;
  /** The keys of the rows, in their order: what a record is opened among. */
  trail: readonly K[];
  /** Who keeps the ones chosen. */
  selection: { toggle: (key: K) => void };
  /** The ones chosen that are still on screen. */
  selected: ReadonlySet<K>;
}

export function useRecord<T extends object, K extends RecordKey, D extends object>(
  session: RecordSession<T, K, D>,
) {
  return useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
}

export function useRecordBatch<K extends RecordKey, R>(batch: RecordBatch<K, R>) {
  return useSyncExternalStore(batch.subscribe, batch.snapshot, batch.snapshot);
}

export function useListing<T extends object, K extends RecordKey>(
  source: Resource<T>,
  key: (row: T) => K,
  asked: CriteriaFor<T> = {},
) {
  const reading = useReading(source, asked);
  const trail = useMemo(() => recordTrail(reading.rows, key), [reading.rows, key]);
  const selection = useMemo(() => new RecordSelection<K>(), [source]);
  const chosen = useSyncExternalStore(
    selection.subscribe,
    selection.snapshot,
    selection.snapshot,
  );
  useEffect(() => {
    selection.reconcile(trail);
  }, [selection, trail]);
  const selected = useMemo(() => {
    const available = new Set(trail);
    return new Set(chosen.keys.filter((id) => available.has(id)));
  }, [chosen, trail]);
  return { ...reading, trail, selection, selected };
}

const NOBODY_CHOOSES = { toggle: () => undefined };

/** What reads it again, answering once it was read: a collection only says how its reading stands. */
function useReloaded({ status, reload }: Pick<Collection, "status" | "reload">) {
  const waiting = useRef<(() => void)[]>([]);
  useEffect(() => {
    if (status === "loading") return;
    for (const done of waiting.current.splice(0)) done();
  });
  return () =>
    new Promise<void>((done) => {
      waiting.current.push(done);
      reload();
    });
}

/**
 * A collection of client-framework as the rows a list of the phone draws: of the phone's tables, of a
 * service, or written by hand. `CollectionList` does it by itself; this is for a list of one's own.
 *
 *     const tickets = useCollection(ticketCollection, { paging: "more", pageSize: 20 });
 *     const listing = useCollectionListing(tickets, useSelection(tickets));
 *     <RecordList listing={listing} name="Tickets" onOpen={open}>…</RecordList>
 *
 * A list of a phone grows as the person goes down it, so its collection is opened with
 * `paging: "more"`; one that walks by pages says so at once.
 */
export function useCollectionListing<T extends object>(
  collection: Collection<T>,
  selection?: ListSelection<T>,
): ListedRows<T, string> {
  const { rows, meta, definition, paging, status, hasMore, dropped, error, more } =
    collection;
  const reload = useReloaded(collection);
  if (paging !== "more")
    throw new TypeError(
      `A list of a phone grows: open ${definition.name ?? definition.key} with { paging: "more" }`,
    );
  const trail = useMemo(
    () => recordTrail(rows, (row) => recordKeyOf(meta ?? definition, row)),
    [rows, meta, definition],
  );
  return {
    rows,
    status,
    hasMore,
    dropped,
    why: status === "failed" ? sentenceOf(error) : undefined,
    more,
    reload,
    trail,
    selection: selection ?? NOBODY_CHOOSES,
    selected: new Set(trail.filter((key) => selection?.isChosen(key) === true)),
  };
}

/** What a person reads of a failure: what happened and what to do, in client-framework's words. */
function sentenceOf(error: unknown): string {
  const { heading, sentence } = explain(error);
  return sentence || heading;
}

/** What was refused of the fields, as the sections of a form place it. */
function issuesOf<T>({ edit, meta, locale }: RecordReading<T>): RecordIssue[] {
  return Object.entries(edit.errors).map(([place, message]) => ({
    id: fieldNameOf(place),
    label: placeLabelsOf(meta, [place], edit.values, locale)[0] ?? fieldNameOf(place),
    message,
  }));
}

/** What follows a record of client-framework on a phone, and the ones it was opened among. */
export interface RecordFormPath<T extends object> {
  /** The way back. What was typed is asked about before leaving. */
  onBack?: () => void;
  /** It was stored: the record as it was left. */
  onSaved?: (record: T) => void;
  /** The keys it was opened among, in their order, and how another of them is opened. */
  trail?: readonly string[];
  onMove?: (key: string) => void;
}

/**
 * A record of client-framework as the form of the phone draws it, and what a person does with it:
 * what was typed, what is missing, the conflict and the save are that record's; what is asked before
 * losing what was typed is the phone's. `RecordForm` does it by itself; this is for a form of one's own.
 *
 *     const { shown, gestures } = useRecordForm(useRecord(ticketRecord, id), { onBack: close });
 *     <RecordView title="Ticket" sections={sections} shown={shown} gestures={gestures} />
 */
export function useRecordForm<T extends object>(
  reading: RecordReading<T>,
  { onBack, onSaved, trail = [], onMove }: RecordFormPath<T> = {},
): { shown: ShownRecord<T, T>; gestures: RecordGestures<T> } {
  const { edit, meta, locale, status } = reading;
  const [asks, setAsks] = useState<{ kind: "leave" | "reload"; then: () => void }>();
  // Where they were going when they chose to store it first: it is gone to once it is stored.
  const next = useRef<(() => void) | undefined>(undefined);
  const store = useStored(reading, (stored) => {
    onSaved?.(stored);
    const go = next.current;
    next.current = undefined;
    go?.();
  });
  const save = async () => {
    const isStored = await store();
    if (!isStored) next.current = undefined;
    return isStored;
  };
  /** Goes, unless something would be lost: what is on its way is waited for, what was typed is asked. */
  const goTo = (then: () => void) => {
    if (edit.saving) next.current = then;
    else if (edit.unsaved) setAsks({ kind: "leave", then });
    else then();
  };
  const missing = placeLabelsOf(meta, edit.missing, edit.values, locale);
  const issues = issuesOf(reading);
  const isDirty = edit.dirty || edit.startsWritten;
  return {
    shown: {
      key: edit.key,
      status: edit.saving ? "saving" : status,
      record: reading.record ?? undefined,
      draft: status === "ready" ? (edit.values as T) : undefined,
      dirty: isDirty,
      readonly: !edit.writable,
      issues,
      blocked: edit.conflict
        ? "El registro cambió. Recarga antes de guardar."
        : missing.length > 0
          ? `Falta: ${missing.join(", ")}`
          : undefined,
      conflict: edit.conflict,
      refused: edit.failure !== null && issues.length === 0,
      why:
        status === "failed"
          ? sentenceOf(reading.error)
          : edit.failure === null
            ? undefined
            : sentenceOf(edit.failure),
      outdated: false,
      place: { position: trail.indexOf(reading.id) + 1, total: trail.length },
      asks: asks?.kind,
    },
    gestures: {
      change: (patch) => {
        // Each name comes with its own value: what the patch is of was checked where it was written.
        const { set } = edit as Editing;
        for (const [name, value] of Object.entries(patch)) set(name, value);
      },
      save,
      discard: edit.discard,
      reload: () =>
        edit.dirty ? setAsks({ kind: "reload", then: reading.reload }) : reading.reload(),
      leave: onBack && (() => goTo(onBack)),
      move:
        onMove &&
        ((position) => {
          const key = trail[position - 1];
          if (key !== undefined) goTo(() => onMove(key));
        }),
      resolve: async (choice) => {
        setAsks(undefined);
        if (choice === "save") {
          next.current = asks?.then;
          await save();
          return;
        }
        edit.discard();
        asks?.then();
      },
      cancel: () => setAsks(undefined),
    },
  };
}
