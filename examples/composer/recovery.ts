import { defineState, type MobileRuntime, type ScreenProps } from "@sincpro/mobile/composer";
import type { DraftRecovery, RecordSession } from "@sincpro/mobile/records";

type Customer = { id: string; version: number; name: string };
type Edit = { name: string };
const drafts = defineState<ReadonlyMap<string, DraftRecovery<Customer>>>(
  "customers.drafts",
  () => new Map(),
);

export function keepCustomerDraft(
  runtime: MobileRuntime,
  props: ScreenProps<{ id: string }>,
  session: RecordSession<Customer, string, Edit>,
) {
  return props.onRevoke(() => {
    const id = props.params.id;
    const state = session.snapshot();
    if (!state.dirty || state.key !== id) return;
    const recovery = session.captureDraft(
      (record, edit) => ({ id: record.id, version: record.version, name: edit.name }),
      runtime.signal,
    );
    runtime.update(drafts, (current) => new Map(current).set(id, recovery));
  });
}

export async function reopen(
  runtime: MobileRuntime,
  props: ScreenProps<{ id: string }>,
  session: RecordSession<Customer, string, Edit>,
) {
  if (runtime.signal.aborted || props.signal.aborted) return;
  const id = props.params.id;
  const pending = runtime.get(drafts).get(id);
  const outcome = await pending;
  if (
    runtime.signal.aborted ||
    props.signal.aborted ||
    runtime.get(drafts).get(id) !== pending
  )
    return;
  const close = () => void session.leave();
  props.signal.addEventListener("abort", close);
  runtime.signal.addEventListener("abort", close);
  try {
    if (!(await session.open(id))) return;
  } finally {
    props.signal.removeEventListener("abort", close);
    runtime.signal.removeEventListener("abort", close);
  }
  if (
    runtime.signal.aborted ||
    props.signal.aborted ||
    runtime.get(drafts).get(id) !== pending
  )
    return;
  function clearRecovery() {
    if (!pending || runtime.signal.aborted) return;
    runtime.update(drafts, (current) => {
      if (current.get(id) !== pending) return current;
      const remaining = new Map(current);
      remaining.delete(id);
      return remaining;
    });
  }
  return { current: session.snapshot().record, outcome, clearRecovery };
}
