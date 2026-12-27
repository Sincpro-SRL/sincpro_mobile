import {
  type Change,
  type ChangeFeed,
  changeFeed,
  type Failure,
  failureOf,
} from "@sincpro/client-framework";

import { type RecordOffer, type RecordTarget, type RecordView, targetId } from "./actions";
import type { RecordKey } from "./definition";
import { RecordSession } from "./session";
import { SnapshotStore } from "./store";

interface Editor {
  snapshot(): {
    dirty: boolean;
    refreshing?: boolean;
    stale?: boolean;
    status: string;
    record?: object;
  };
  save(): Promise<boolean>;
  discard(): void;
  leave(): Promise<boolean>;
  invalidate(): Promise<void>;
}
type Held = {
  mounts: number;
  session: Editor;
  target: RecordTarget;
  title: string;
  definition: object;
  off: () => void;
  opening?: Promise<boolean>;
};
type Transition = () => void | Promise<unknown>;
export interface WorkspaceState {
  online: boolean;
  dirty: readonly RecordTarget[];
  pending?: { target: RecordTarget; title: string };
  saving: boolean;
  leaving: boolean;
  running: readonly string[];
  problem?: { target: RecordTarget; failure: Failure; error: unknown };
}
function touches(change: Change, target: RecordTarget) {
  const keys = change.keys[target.entity];
  return (
    change.entities.includes(target.entity) &&
    (!keys?.length || keys.includes(String(target.key)))
  );
}

/** One screen. Share a feed only within one authenticated data scope. */
export class RecordWorkspace extends SnapshotStore<WorkspaceState> {
  private readonly editors = new Map<string, Held>();
  private readonly invalid = new Set<Held>();
  private readonly presented = new Map<
    string,
    { target: RecordTarget; revision: symbol; rows: Map<object, number> }
  >();
  private readonly expired = new WeakMap<object, Set<string>>();
  private readonly offeredAt = new WeakMap<RecordOffer, symbol>();
  private readonly observers = new Map<(change: Change) => void, string>();
  private stop?: () => void;
  private skip?: Editor;
  private next?: Transition;
  private closed = false;
  private owners = 0;
  retain() {
    this.owners++;
    return () => {
      this.owners--;
      queueMicrotask(() => {
        if (!this.owners) this.dispose();
      });
    };
  }
  constructor(readonly changes: ChangeFeed = changeFeed()) {
    super({ online: true, dirty: [], running: [], saving: false, leaving: false });
  }
  private listen() {
    if (this.closed) throw new Error("Disposed record workspace");
    this.stop ??= this.changes.follow((change) => {
      for (const item of this.editors.values()) {
        if (
          item.session === this.skip ||
          !touches(change, item.target) ||
          this.invalid.has(item)
        )
          continue;
        this.invalid.add(item);
        queueMicrotask(() => {
          if (this.invalid.delete(item)) void item.session.invalidate();
        });
      }
      this.expireOffers(change);
      for (const notify of this.observers.keys()) notify(change);
    });
  }

  private expireOffers(change?: Change) {
    let changed = false;
    for (const [id, slot] of this.presented) {
      if (change && !touches(change, slot.target)) continue;
      slot.revision = Symbol();
      changed = true;
      const saved =
        this.skip && this.editors.get(id)?.session === this.skip
          ? this.skip.snapshot().record
          : undefined;
      for (const row of slot.rows.keys()) {
        if (row === saved) continue;
        const targets = this.expired.get(row) ?? new Set<string>();
        targets.add(id);
        this.expired.set(row, targets);
      }
    }
    if (changed) this.update({});
  }

  /** A dialog can outlive a render. Replacements share a revision until the target changes. */
  watchOffers(offers: readonly RecordOffer[]) {
    this.listen();
    const registered = offers.map((offer) => {
      const id = targetId(offer.target);
      const slot = this.presented.get(id) ?? {
        target: offer.target,
        revision: Symbol(),
        rows: new Map<object, number>(),
      };
      this.presented.set(id, slot);
      if (!this.offeredAt.has(offer)) this.offeredAt.set(offer, slot.revision);
      const row = offer.subject;
      slot.rows.set(row, (slot.rows.get(row) ?? 0) + 1);
      return { id, slot, row };
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // Layout effects release and rebind in one turn, including StrictMode remounts.
      queueMicrotask(() => {
        for (const { id, slot, row } of registered) {
          const count = slot.rows.get(row)!;
          if (count > 1) slot.rows.set(row, count - 1);
          else slot.rows.delete(row);
          if (!slot.rows.size && this.presented.get(id) === slot) this.presented.delete(id);
        }
      });
    };
  }
  watch(entity: string, refresh: () => void) {
    this.listen();
    let active = true,
      queued = false;
    const listener = (change: Change) => {
      if (!change.entities.includes(entity) || queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (active && !this.closed) refresh();
      });
    };
    this.observers.set(listener, entity);
    return () => {
      active = false;
      this.observers.delete(listener);
    };
  }
  announce(operation: string, targets: readonly RecordTarget[]) {
    if (!this.closed) this.publish(operation, targets);
  }
  /** A commit still belongs to its original feed if the initiating screen unmounted. */
  private publish(operation: string, targets: readonly RecordTarget[]) {
    if (!targets.length) return;
    const entities = [...new Set(targets.map((t) => t.entity))];
    const keys = Object.fromEntries(
      entities.map((name) => [
        name,
        targets.filter((t) => t.entity === name).map((t) => String(t.key)),
      ]),
    );
    this.changes.announce({ operation, entities, keys });
  }
  setOnline(online: boolean) {
    this.update({ online });
  }
  private changed() {
    this.update({
      dirty: [...this.editors.values()]
        .filter((h) => h.session.snapshot().dirty)
        .map((h) => h.target),
    });
  }
  session<T extends object, K extends RecordKey, D extends object>(
    view: RecordView<T, K, D>,
    key: K,
  ) {
    this.listen();
    const target = view.target(key),
      id = targetId(target),
      existing = this.editors.get(id);
    if (existing) {
      if (existing.definition !== view.records)
        throw new Error("Different sources for " + id);
      return existing.session as RecordSession<T, K, D>;
    }
    const session: RecordSession<T, K, D> = new RecordSession(
      view.records,
      [key],
      undefined,
      () => {
        if (view.announcesWrites) return;
        this.skip = session;
        try {
          this.publish("save", [target]);
        } finally {
          this.skip = undefined;
        }
      },
    );
    const off = session.subscribe(() => this.changed());
    this.editors.set(id, {
      mounts: 0,
      target,
      title: view.title,
      session,
      definition: view.records,
      off,
    });
    return session;
  }
  /** Release clean readers on unmount. A folded editor with a draft still guards exit. */
  mount<T extends object, K extends RecordKey, D extends object>(
    view: RecordView<T, K, D>,
    key: K,
  ) {
    const id = targetId(view.target(key));
    const session = this.session(view, key),
      held = this.editors.get(id)!;
    held.mounts++;
    void this.open(view, key);
    return () => {
      held.mounts--;
      queueMicrotask(() => {
        if (
          this.closed ||
          held.mounts ||
          session.snapshot().dirty ||
          this.editors.get(id) !== held
        )
          return;
        held.off();
        this.invalid.delete(held);
        this.editors.delete(id);
        void session.leave();
      });
    };
  }
  reading<T extends object, K extends RecordKey, D extends object>(
    view: RecordView<T, K, D>,
    key: K,
  ) {
    const held = this.editors.get(targetId(view.target(key)));
    if (held && held.definition !== view.records)
      throw new Error("Different sources for " + view.entity);
    return held?.session as RecordSession<T, K, D> | undefined;
  }
  async open<T extends object, K extends RecordKey, D extends object>(
    view: RecordView<T, K, D>,
    key: K,
  ) {
    const session = this.session(view, key),
      held = this.editors.get(targetId(view.target(key)))!;
    if (session.snapshot().status === "idle") held.opening = session.open(key);
    await held.opening;
    return session;
  }
  /** Call from host focus/resume. Dirty sessions retain their draft. */
  refresh() {
    if (this.closed) return;
    this.expireOffers();
    for (const item of this.editors.values()) void item.session.invalidate();
    for (const [notify, entity] of this.observers)
      notify({ operation: "refresh", entities: [entity], keys: {} });
  }
  async request(go: Transition) {
    if (
      this.closed ||
      this.state.leaving ||
      this.next ||
      this.state.saving ||
      this.state.running.length ||
      [...this.editors.values()].some((e) => e.session.snapshot().status === "saving")
    )
      return false;
    const dirty = this.state.dirty[0];
    if (dirty) {
      this.next = go;
      this.update({
        pending: { target: dirty, title: this.editors.get(targetId(dirty))!.title },
      });
      return false;
    }
    this.update({ leaving: true });
    try {
      await go();
      return true;
    } finally {
      this.update({ leaving: false });
    }
  }
  cancel() {
    if (!this.state.saving) {
      this.next = undefined;
      this.update({ pending: undefined });
    }
  }
  async resolve(choice: "save" | "discard") {
    const { pending, saving } = this.state,
      go = this.next;
    if (!pending || saving || !go || this.closed) return false;
    const item = this.editors.get(targetId(pending.target))!;
    this.update({ saving: true });
    let proceed = false;
    try {
      if (choice === "discard") {
        item.session.discard();
        proceed = true;
      } else proceed = await item.session.save();
    } finally {
      this.next = undefined;
      this.update({ pending: undefined, saving: false });
    }
    return proceed && !this.closed ? this.request(go) : false;
  }
  available(offer: RecordOffer, state: Readonly<WorkspaceState> = this.state) {
    const id = targetId(offer.target),
      held = this.editors.get(id),
      editor = held?.session.snapshot();
    return (
      !this.closed &&
      (!this.offeredAt.has(offer) ||
        this.offeredAt.get(offer) === this.presented.get(id)?.revision) &&
      (!!held || !this.expired.get(offer.subject)?.has(id)) &&
      (!held || !this.invalid.has(held)) &&
      !state.leaving &&
      !state.pending &&
      !state.saving &&
      !state.running.includes(id) &&
      !offer.blocked &&
      (!offer.requiresNetwork || state.online) &&
      (!editor ||
        (!editor.dirty &&
          !editor.stale &&
          !editor.refreshing &&
          editor.status === "ready" &&
          editor.record === offer.subject)) &&
      offer.current()
    );
  }
  async run(offer: RecordOffer) {
    if (!this.available(offer)) return false;
    const id = targetId(offer.target);
    const origin = this.editors.get(id);
    this.update({ running: [...this.state.running, id], problem: undefined });
    try {
      const affected = await offer.execute();
      this.publish(offer.id, affected);
      return true;
    } catch (error) {
      const failure = failureOf(error);
      this.update({ problem: { target: offer.target, error, failure } });
      if (failure.kind === "conflict" && origin && this.editors.get(id) === origin)
        void origin.session.invalidate();
      return false;
    } finally {
      this.update({ running: this.state.running.filter((key) => key !== id) });
    }
  }
  clearProblem() {
    this.update({ problem: undefined });
  }
  dispose() {
    this.closed = true;
    this.stop?.();
    this.observers.clear();
    this.presented.clear();
    this.invalid.clear();
    this.next = undefined;
    for (const held of this.editors.values()) {
      held.off();
      void held.session.leave();
    }
    this.editors.clear();
  }
}
