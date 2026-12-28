import { type Change, type ChangeFeed, changeFeed } from "@sincpro/client-framework";

import {
  type RecordOffer,
  type RecordTarget,
  type RecordView,
  sameOffer,
  targetId,
} from "./actions";
import { type ActionState, ActionStore } from "./actionScope";
import type { RecordKey } from "./definition";
import { RecordSession } from "./session";
import { SnapshotStore } from "./store";
export type { RecordProblem } from "./actionScope";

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
  /** Undefined for standalone use, zero for a folded block pending cleanup. */
  mounts?: number;
  session: Editor;
  target: RecordTarget;
  title: string;
  definition: object;
  off: () => void;
  opening?: Promise<boolean>;
};
type Transition = () => void | Promise<unknown>;
type Presentation = { offer: RecordOffer; revision: symbol; count: number };

function numericVersion(row: object) {
  return "version" in row && typeof row.version === "number" && Number.isFinite(row.version)
    ? row.version
    : undefined;
}

const actionStore = Symbol("actions");

/** Share this instance across visits to the same flow in one account. */
export class RecordActionScope {
  readonly [actionStore]: ActionStore;
  constructor(signal: AbortSignal) {
    this[actionStore] = new ActionStore(signal);
  }
  readonly snapshot = (): Readonly<ActionState> => this[actionStore].snapshot();
  readonly subscribe = (listener: () => void) => this[actionStore].subscribe(listener);
}

export interface WorkspaceState extends ActionState {
  online: boolean;
  dirty: readonly RecordTarget[];
  pending?: { target: RecordTarget; title: string };
  saving: boolean;
  leaving: boolean;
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
  private readonly presented = new Map<string, Set<Presentation>>();
  // Preserve typed keys locally. Only a ChangeFeed notification loses the key type.
  private readonly revisions = new Map<string, Map<RecordKey, symbol>>();
  private readonly rowAt = new WeakMap<object, Map<string, symbol>>();
  private readonly offeredAt = new WeakMap<RecordOffer, Presentation>();
  private readonly savedVersions = new Map<string, number>();
  private readonly observers = new Map<() => void, string>();
  private stop?: () => void;
  private stopConflicts?: () => void;
  private readonly actionOwner = Symbol("workspace");
  private readonly actions: ActionStore;
  private readonly subscriptions = new Set<() => void>();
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
  constructor(
    readonly changes: ChangeFeed = changeFeed(),
    scope?: RecordActionScope,
  ) {
    const actions = scope?.[actionStore] ?? new ActionStore();
    super({
      online: true,
      dirty: [],
      ...actions.snapshot(),
      saving: false,
      leaving: false,
    });
    this.actions = actions;
  }
  // Read through even before React subscribes. Never retain a workspace during render.
  protected override readSnapshot() {
    if (this.closed) return this.state;
    const actions = this.actions.snapshot();
    if (actions.running !== this.state.running || actions.problems !== this.state.problems)
      this.state = { ...this.state, ...actions };
    return this.state;
  }
  protected override observe(listener: () => void) {
    if (this.closed) return () => {};
    const local = super.observe(listener);
    const shared = this.actions.subscribe(() => {
      if (!this.closed) listener();
    });
    const off = () => {
      local();
      shared();
      this.subscriptions.delete(off);
    };
    this.subscriptions.add(off);
    return off;
  }
  private listen() {
    if (this.closed) throw new Error("Disposed record workspace");
    this.stopConflicts ??= this.actions.followConflicts(this.actionOwner, (target) => {
      if (this.closed) return;
      void this.editors.get(targetId(target))?.session.invalidate();
      this.invalidateConflict(target);
    });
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
      this.reloadLists(change.entities);
    });
  }
  private reloadLists(entities?: readonly string[]) {
    for (const [notify, entity] of this.observers)
      if (!entities || entities.includes(entity)) notify();
  }
  private invalidateConflict(target: RecordTarget) {
    if (this.closed) return;
    this.revisions.get(target.entity)?.delete(target.key);
    if (this.presented.has(targetId(target))) this.update({});
    this.reloadLists([target.entity]);
  }

  private revisionFor({ entity, key }: RecordTarget) {
    let keys = this.revisions.get(entity);
    if (!keys) {
      keys = new Map();
      this.revisions.set(entity, keys);
    }
    const revision = keys.get(key) ?? Symbol();
    keys.set(key, revision);
    return revision;
  }

  private rememberRow(row: object, id: string, revision: symbol, committed = false) {
    const seen = this.rowAt.get(row) ?? new Map<string, symbol>();
    if (committed || !seen.has(id)) seen.set(id, revision);
    this.rowAt.set(row, seen);
  }

  private expireOffers(change?: Change) {
    if (!change) this.revisions.clear();
    else
      for (const entity of change.entities) {
        const keys = change.keys[entity];
        if (!keys?.length) this.revisions.delete(entity);
        else {
          const revisions = this.revisions.get(entity);
          if (!revisions) continue;
          for (const key of keys) {
            revisions.delete(key);
            const numeric = Number(key);
            if (Number.isFinite(numeric) && String(numeric) === key)
              revisions.delete(numeric);
          }
        }
      }
    for (const active of this.presented.values()) {
      const first = active.values().next().value;
      if (first && (!change || touches(change, first.offer.target))) {
        this.update({});
        break;
      }
    }
  }

  /** Overlapping equivalent renders share consent. A different action never revives it. */
  watchOffers(offers: readonly RecordOffer[]) {
    this.listen();
    let restored = false;
    const registered = offers.map((offer) => {
      const id = targetId(offer.target);
      const active = this.presented.get(id) ?? new Set<Presentation>();
      this.presented.set(id, active);
      const revision = this.revisionFor(offer.target);
      this.rememberRow(offer.subject, id, revision);

      const previous = this.offeredAt.get(offer);
      const original = previous?.revision ?? revision;
      const group = [...active].find(
        (item) => item.revision === original && sameOffer(item.offer, offer),
      ) ?? { offer, revision: original, count: 0 };
      if (previous?.count === 0 && original === revision) restored = true;
      group.count++;
      active.add(group);
      this.offeredAt.set(offer, group);
      return { id, active, group };
    });
    if (restored) this.update({});
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // Layout effects release and rebind in one turn, including StrictMode remounts.
      queueMicrotask(() => {
        for (const { id, active, group } of registered) {
          if (--group.count === 0) active.delete(group);
          if (!active.size && this.presented.get(id) === active) this.presented.delete(id);
        }
      });
    };
  }
  watch(entity: string, refresh: () => void) {
    this.listen();
    let active = true,
      queued = false;
    const listener = () => {
      if (queued) return;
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
      if (existing.mounts === 0) existing.mounts = undefined;
      return existing.session as RecordSession<T, K, D>;
    }
    const session: RecordSession<T, K, D> = new RecordSession(
      view.records,
      [key],
      undefined,
      (saved) => {
        const version = numericVersion(saved);
        if (!this.closed && version !== undefined) this.savedVersions.set(id, version);
        if (!view.announcesWrites) {
          this.skip = session;
          try {
            this.publish("save", [target]);
          } finally {
            this.skip = undefined;
          }
        }
        if (!this.closed) this.rememberRow(saved, id, this.revisionFor(target), true);
      },
    );
    const held: Held = {
      target,
      title: view.title,
      session,
      definition: view.records,
      off: session.subscribe(() => {
        this.changed();
        if (held.mounts === 0) this.releaseReader(id, held);
      }),
    };
    this.editors.set(id, held);
    return session;
  }

  private releaseReader(id: string, held: Held) {
    if (held.session.snapshot().dirty) return;
    queueMicrotask(() => {
      if (
        this.closed ||
        held.mounts !== 0 ||
        held.session.snapshot().dirty ||
        this.editors.get(id) !== held ||
        (this.state.pending && targetId(this.state.pending.target) === id)
      )
        return;
      held.off();
      this.invalid.delete(held);
      this.editors.delete(id);
      void held.session.leave();
      this.changed();
    });
  }
  /** Release clean readers on unmount. A folded editor with a draft still guards exit. */
  mount<T extends object, K extends RecordKey, D extends object>(
    view: RecordView<T, K, D>,
    key: K,
  ) {
    const id = targetId(view.target(key));
    this.session(view, key);
    const held = this.editors.get(id)!;
    held.mounts = (held.mounts ?? 0) + 1;
    void this.open(view, key);
    let mounted = true;
    return () => {
      if (!mounted) return;
      mounted = false;
      held.mounts = held.mounts! - 1;
      if (!held.mounts) this.releaseReader(id, held);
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
    this.reloadLists();
  }
  async request(go: Transition) {
    if (
      this.closed ||
      this.state.leaving ||
      this.next ||
      this.state.saving ||
      this.actions.runningFor(this.actionOwner) ||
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
  private finishDecision() {
    const pending = this.state.pending;
    this.next = undefined;
    this.update({ pending: undefined, saving: false });
    if (!pending) return;
    const id = targetId(pending.target),
      item = this.editors.get(id);
    if (item?.mounts === 0) this.releaseReader(id, item);
  }
  cancel() {
    if (!this.state.saving) this.finishDecision();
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
      this.finishDecision();
    }
    return proceed && !this.closed ? this.request(go) : false;
  }
  available(offer: RecordOffer, state: Readonly<WorkspaceState> = this.snapshot()) {
    const id = targetId(offer.target),
      held = this.editors.get(id),
      editor = held?.session.snapshot(),
      presentation = this.offeredAt.get(offer),
      seen = this.rowAt.get(offer.subject)?.get(id),
      revision = this.revisions.get(offer.target.entity)?.get(offer.target.key),
      saved = this.savedVersions.get(id),
      version = numericVersion(offer.subject);
    return (
      !this.closed &&
      (!presentation || (presentation.count > 0 && presentation.revision === revision)) &&
      (!!held || seen === undefined || seen === revision) &&
      (saved === undefined || (version !== undefined && version >= saved)) &&
      (!held || !this.invalid.has(held)) &&
      !state.leaving &&
      !state.pending &&
      !state.saving &&
      !state.running.includes(id) &&
      this.actions.available(id) &&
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
    const fromList = this.offeredAt.has(offer);
    return this.actions.run(
      this.actionOwner,
      offer,
      (affected) => this.publish(offer.id, affected),
      () => {
        if (origin && this.editors.get(id) === origin) void origin.session.invalidate();
        if (fromList || this.presented.has(id)) this.invalidateConflict(offer.target);
      },
    );
  }
  clearProblem(problem = this.actions.snapshot().problem) {
    if (!this.closed) this.actions.clearProblem(problem);
  }
  dispose() {
    this.closed = true;
    this.stop?.();
    this.stopConflicts?.();
    for (const off of this.subscriptions) off();
    this.state = { ...this.state, running: [], problems: [], problem: undefined };
    this.observers.clear();
    this.presented.clear();
    this.revisions.clear();
    this.savedVersions.clear();
    this.invalid.clear();
    this.next = undefined;
    for (const held of this.editors.values()) {
      held.off();
      void held.session.leave();
    }
    this.editors.clear();
  }
}
