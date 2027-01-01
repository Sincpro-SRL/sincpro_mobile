import { type Failure, failureOf } from "@sincpro/client-framework";

import { ChecksFailed } from "../../exceptions";
import {
  type RecordEditor,
  type RecordIssue,
  type RecordKey,
  recordTrail,
} from "./definition";
import { SnapshotStore } from "./store";

/** A session-scoped handoff. No entity, raw error or live editor crosses the boundary. */
export type DraftRecovery<S> = Promise<
  | { status: "draft"; draft: S }
  | { status: "failed"; kind: Failure["kind"]; draft: S }
  | { status: "saved" }
  | undefined
>;
type SaveListener = (kind?: Failure["kind"]) => void;

export type RecordIntent<K> =
  { kind: "move"; key: K } | { kind: "leave" } | { kind: "reload" };
export interface RecordState<T, K, D> {
  status: "idle" | "loading" | "failed" | "ready" | "saving" | "closed";
  key?: K;
  position: number;
  total: number;
  record?: T;
  draft?: Readonly<D>;
  dirty: boolean;
  stale?: boolean;
  refreshing?: boolean;
  issues: readonly RecordIssue[];
  failure?: Failure;
  error?: unknown;
  refreshError?: unknown;
  pending?: RecordIntent<K>;
}
function sameFields<D extends object>(a: Readonly<D>, b: Readonly<D>) {
  const keys = Object.keys(a) as (keyof D)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && Object.is(a[k], b[k]))
  );
}
function issuesOf(error: unknown): RecordIssue[] {
  if (!(error instanceof ChecksFailed)) return [];
  return error.failures.map(({ path, rule, message }) => ({
    id: path.join(".") || rule,
    label: path.at(-1) ?? rule,
    message,
  }));
}
function uniqueIssues(issues: readonly RecordIssue[]) {
  const fields = new Map<string, RecordIssue>();
  for (const issue of issues) {
    const existing = fields.get(issue.id);
    fields.set(
      issue.id,
      existing
        ? { ...existing, message: [existing.message, issue.message].join("\n") }
        : issue,
    );
  }
  return [...fields.values()];
}

/** One editing session, independent of the renderer or router. Only drafts are patched. */
export class RecordSession<
  T extends object,
  K extends RecordKey,
  D extends object,
> extends SnapshotStore<RecordState<T, K, D>> {
  readonly trail: readonly K[];
  private reading?: AbortController;
  private revision = 0;
  private saveListeners = new Set<SaveListener>();
  private baseline?: Readonly<D>;
  private refused: readonly RecordIssue[] = [];
  constructor(
    readonly records: RecordEditor<T, K, D>,
    trail: readonly K[],
    private readonly onLeave?: () => void,
    private readonly committed?: (record: T) => void,
  ) {
    super({
      status: "idle",
      position: 0,
      total: trail.length,
      stale: false,
      dirty: false,
      issues: [],
    });
    this.trail = recordTrail(trail, (key) => key);
  }
  get hasBackAction() {
    return !!this.onLeave;
  }
  open(key: K) {
    if (!this.trail.includes(key)) throw new RangeError("Record outside the trail");
    return this.request({ kind: "move", key });
  }
  move(position: number) {
    if (!Number.isInteger(position) || position < 1 || position > this.trail.length)
      throw new RangeError("Invalid record position");
    return this.open(this.trail[position - 1]);
  }
  reload() {
    return this.request({ kind: "reload" });
  }
  leave() {
    return this.request({ kind: "leave" });
  }
  cancel() {
    if (this.state.status !== "saving") this.update({ pending: undefined });
  }

  private async request(intent: RecordIntent<K>) {
    if (
      (this.state.status === "loading" && this.state.dirty) ||
      this.state.status === "saving" ||
      this.state.status === "closed" ||
      this.state.pending
    )
      return false;
    if (
      intent.kind === "move" &&
      intent.key === this.state.key &&
      this.state.status === "ready"
    )
      return true;
    if (this.state.dirty) {
      this.update({ pending: intent });
      return false;
    }
    return this.follow(intent);
  }

  async resolve(choice: "discard" | "save", onSaved?: (record: T) => void) {
    const { pending, status } = this.state;
    if (!pending || status !== "ready") return false;
    if (choice === "save" && !(await this.commit(onSaved))) return false;
    if (this.state.pending !== pending) return false;
    return this.follow(pending);
  }

  private async follow(intent: RecordIntent<K>): Promise<boolean> {
    this.reading?.abort();
    if (intent.kind === "leave") {
      this.baseline = undefined;
      this.refused = [];
      this.update({
        status: "closed",
        refreshing: false,
        pending: undefined,
        dirty: false,
        record: undefined,
        draft: undefined,
        issues: [],
        key: undefined,
        position: 0,
        error: undefined,
        failure: undefined,
      });
      this.onLeave?.();
      return true;
    }
    const key = intent.kind === "reload" ? this.state.key : intent.key;
    if (key === undefined) return false;
    const request = new AbortController();
    this.reading = request;
    const revision = this.revision;
    const preserve = this.state.dirty;
    if (preserve)
      this.update({
        status: "loading",
        refreshing: false,
        pending: undefined,
        refreshError: undefined,
      });
    else
      this.update({
        status: "loading",
        refreshing: false,
        key,
        position: this.trail.indexOf(key) + 1,
        dirty: false,
        record: undefined,
        draft: undefined,
        issues: [],
        failure: undefined,
        error: undefined,
        pending: undefined,
      });
    try {
      const record = await this.records.read(key, request.signal);
      if (request.signal.aborted) return false;
      const changed = revision !== this.revision;
      this.accept(key, record, changed);
      if (changed) void this.invalidate();
      return true;
    } catch (error) {
      if (request.signal.aborted) return false;
      if (
        !preserve &&
        revision !== this.revision &&
        !this.state.dirty &&
        !this.state.pending &&
        this.state.status === "loading"
      )
        return this.reload();
      if (preserve) this.update({ status: "ready", refreshError: error });
      else this.update({ status: "failed", error, failure: failureOf(error) });
      return false;
    } finally {
      if (this.reading === request) this.reading = undefined;
    }
  }
  /** Refresh a clean reader without dropping its last successful result. */
  async invalidate() {
    const { key, status, dirty, pending } = this.state;
    if (status === "closed" || key === undefined) return;
    const revision = ++this.revision;
    if (dirty || pending || status === "saving" || status === "loading") {
      this.update({ stale: true });
      return;
    }
    if (status !== "ready") {
      await this.reload();
      return;
    }
    this.reading?.abort();
    const request = new AbortController();
    this.reading = request;
    const original = this.state.record;
    this.update({ refreshing: true });
    try {
      const row = await this.records.read(key, request.signal);
      if (request.signal.aborted || this.state.record !== original) return;
      if (revision !== this.revision || this.state.dirty || this.state.status !== "ready")
        this.update({ stale: true, refreshing: false });
      else this.accept(key, row);
    } catch (error) {
      if (!request.signal.aborted)
        this.update({ refreshError: error, stale: true, refreshing: false });
    } finally {
      if (this.reading === request) this.reading = undefined;
    }
  }

  private accept(key: K, record: T, stale = false) {
    if (this.records.key(record) !== key)
      throw new Error("The answer belongs to another record");
    this.baseline = this.records.draft(record);
    this.refused = [];
    this.update({
      key,
      position: this.trail.indexOf(key) + 1,
      refreshError: undefined,
      record,
      draft: this.baseline,
      stale,
      refreshing: false,
      status: "ready",
      dirty: false,
      issues: [],
      failure: undefined,
      error: undefined,
    });
  }
  change(patch: Partial<D>) {
    const { record, draft, status } = this.state;
    if (!record || !draft || status !== "ready" || !this.baseline || this.state.pending)
      return;
    const next = { ...draft, ...patch } as D;
    const dirty = !(this.records.equal ?? sameFields)(this.baseline, next);
    this.refused = this.refused.filter(
      (issue) => !Object.hasOwn(patch, issue.id.split(".")[0]),
    );
    const issues = dirty
      ? uniqueIssues([...(this.records.validate?.(next, record) ?? []), ...this.refused])
      : [];
    const becameClean = this.state.dirty && !dirty;
    const conflict = dirty && this.state.failure?.kind === "conflict";
    this.update({
      draft: next,
      dirty,
      issues,
      ...(conflict ? {} : { error: undefined, failure: undefined }),
    });
    if (becameClean && this.state.stale) void this.invalidate();
  }
  discard() {
    if (this.state.status !== "ready") return;
    this.refused = [];
    this.update({
      draft: this.baseline,
      dirty: false,
      issues: [],
      error: undefined,
      refreshError: undefined,
      failure: undefined,
      pending: undefined,
    });
    if (this.state.stale) void this.invalidate();
  }
  /** Capture only permitted fields. The signal belongs to the account, never to the outgoing visit. */
  captureDraft<S>(
    project: (record: T, draft: Readonly<D>) => S,
    signal: AbortSignal,
  ): DraftRecovery<S> {
    const { dirty, record, draft, status, failure } = this.state;
    if (signal.aborted || !dirty || !record || !draft) return Promise.resolve(undefined);
    const listeners = this.saveListeners;
    const copy = project(record, draft);
    if (signal.aborted) return Promise.resolve(undefined);
    if (status !== "saving")
      return Promise.resolve(
        failure
          ? { status: "failed", kind: failure.kind, draft: copy }
          : { status: "draft", draft: copy },
      );
    return new Promise((resolve) => {
      function cancel() {
        listeners.delete(done);
        resolve(undefined);
      }
      function done(kind?: Failure["kind"]) {
        signal.removeEventListener("abort", cancel);
        resolve(kind ? { status: "failed", kind, draft: copy } : { status: "saved" });
      }
      listeners.add(done);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
  async save(onSaved?: (record: T) => void) {
    if (this.state.pending) return false;
    return this.commit(onSaved);
  }
  private async commit(onSaved?: (record: T) => void) {
    const { status, record, draft, key, dirty, issues, failure } = this.state;
    if (status !== "ready" || !record || !draft || key === undefined || !dirty) return false;
    if (issues.length || failure?.kind === "conflict") {
      this.cancel();
      return false;
    }
    // Bind recovery to this attempt even if a subscriber starts another save immediately.
    const listeners = new Set<SaveListener>();
    this.saveListeners = listeners;
    const interruptedRefresh = !!this.reading && !this.reading.signal.aborted;
    this.reading?.abort();
    this.update({
      status: "saving",
      refreshing: false,
      failure: undefined,
      error: undefined,
    });
    let saved: T;
    let refused: Failure["kind"] | undefined;
    try {
      saved = await this.records.write(record, draft);
      this.accept(key, saved, !!this.state.stale);
    } catch (error) {
      const refusal = failureOf(error);
      refused = refusal.kind;
      this.refused = uniqueIssues((this.records.issuesOf ?? issuesOf)(error));
      this.update({
        status: "ready",
        pending: undefined,
        issues: this.refused,
        stale: interruptedRefresh || this.state.stale,
        error,
        failure: refusal,
      });
      return false;
    } finally {
      for (const done of listeners) done(refused);
      listeners.clear();
    }
    if (this.state.stale && !this.state.pending) void this.invalidate();
    this.committed?.(saved);
    onSaved?.(saved);
    return true;
  }
}
