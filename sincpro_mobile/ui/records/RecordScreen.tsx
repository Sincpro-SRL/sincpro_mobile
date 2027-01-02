import { type RecordKey, type RecordSession } from "@sincpro/mobile/records";

import { recordParts } from "./composition";
import { useRecord } from "./hooks";
import { type RecordFrame, RecordView } from "./RecordView";

export interface RecordScreenProps<
  T extends object,
  K extends RecordKey,
  D extends object,
> extends RecordFrame<T, D> {
  session: RecordSession<T, K, D>;
  onSaved?: (record: T) => void;
}
function SingleRecordScreen<T extends object, K extends RecordKey, D extends object>({
  session,
  onSaved,
  ...frame
}: RecordScreenProps<T, K, D>) {
  const state = useRecord(session);
  const { pending, issues, status, failure } = state;
  const conflict = failure?.kind === "conflict";
  const blocked = conflict
    ? "El registro cambió. Recarga antes de guardar."
    : issues.length
      ? "Corrige los campos marcados."
      : undefined;
  if (status === "closed") return null;
  return (
    <RecordView<T, D>
      {...frame}
      gestures={{
        change: (patch) => session.change(patch),
        save: () => session.save(onSaved),
        discard: () => session.discard(),
        reload: () => void session.reload(),
        leave: session.hasBackAction ? () => void session.leave() : undefined,
        move: (position) => void session.move(position),
        resolve: (choice) => void session.resolve(choice, onSaved),
        cancel: () => session.cancel(),
      }}
      shown={{
        key: `${typeof state.key}:${state.key}`,
        status: status === "idle" ? "loading" : status,
        record: state.record,
        draft: state.draft,
        dirty: state.dirty,
        issues,
        blocked,
        conflict,
        refused: !!failure,
        outdated: !!state.refreshError,
        place: { position: state.position, total: state.total },
        asks: pending && (pending.kind === "reload" ? "reload" : "leave"),
      }}
    />
  );
}
export const RecordScreen = Object.assign(SingleRecordScreen, recordParts);
