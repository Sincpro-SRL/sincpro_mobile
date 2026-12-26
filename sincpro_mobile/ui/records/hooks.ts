import { type CriteriaFor, type Resource } from "@sincpro/criteria";
import { useReading } from "@sincpro/criteria-react";
import {
  type RecordBatch,
  type RecordKey,
  RecordSelection,
  type RecordSession,
  recordTrail,
} from "@sincpro/mobile/records";
import { useEffect, useMemo, useSyncExternalStore } from "react";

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
