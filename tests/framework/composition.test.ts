import assert from "node:assert/strict";
import test from "node:test";

import {
  allMatching,
  BoundedContext,
  changeFeed,
  chosen,
  Command,
  Feature,
  Query,
  SelectionTooLarge,
  toggled,
} from "@sincpro/client-framework";
import { type Criteria, fromRows, type Page, resource } from "@sincpro/criteria";
import {
  createMobileComposer,
  createRuntime,
  defineScreen,
  defineState,
} from "@sincpro/mobile/composer";
import { StaleAggregate } from "@sincpro/mobile/exceptions";
import {
  actionMenu,
  defineRecords,
  recordAction,
  RecordActionScope,
  recordPoint,
  recordView,
  RecordWorkspace,
  selectionKeys,
} from "@sincpro/mobile/records";
import { memoryRouter } from "@sincpro/mobile/testing";

type Row = { id: number; name: string; version: number };
class Read extends Query<Row> {
  constructor(readonly id: number) {
    super();
  }
}
class Save extends Command<Row> {
  constructor(readonly row: Row) {
    super();
  }
}
class Search extends Query<Page<Row>> {
  constructor(readonly asked: Criteria<Row>) {
    super();
  }
}
function catalog(entity: string) {
  const bus = new BoundedContext(entity);
  const calls = { reads: 0, writes: 0 };
  const rows = new Map([0, 1, 2].map((id) => [id, { id, name: entity, version: 1 }]));
  bus.feature(Read)(
    class GetRow extends Feature<Read, Row> {
      async execute({ id }: Read) {
        calls.reads++;
        return rows.get(id)!;
      }
    },
  );
  bus.feature(Save)(
    class SaveRow extends Feature<Save, Row> {
      async execute({ row }: Save) {
        calls.writes++;
        if (rows.get(row.id)?.version !== row.version) throw new StaleAggregate("changed");
        const saved = { ...row, version: row.version + 1 };
        rows.set(row.id, saved);
        return saved;
      }
    },
  );
  bus.feature(Search)(
    class Find extends Feature<Search, Page<Row>> {
      async execute({ asked }: Search) {
        return resource(fromRows([...rows.values()], { identity: "id" })).page(asked);
      }
    },
  );
  const records = defineRecords<Row, number, { name: string }>({
    bus,
    key: (r) => r.id,
    get: (id) => new Read(id),
    search: (q) => new Search(q),
    draft: (r) => ({ name: r.name }),
    save: (r, d) => new Save({ ...r, ...d }),
    validate: (d) => (d.name ? [] : [{ id: "name", label: "Name", message: "Required" }]),
  });
  return { view: recordView(entity, records), calls, rows };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("one session per typed target, every editor participates in a single exit", async () => {
  const a = catalog("members.Member"),
    b = catalog("access.Account"),
    screen = new RecordWorkspace();
  const [member, again, account] = await Promise.all([
    screen.open(a.view, 0),
    screen.open(a.view, 0),
    screen.open(b.view, 0),
  ]);
  assert.equal(member, again);
  assert.equal(a.calls.reads, 1);
  account.change({ name: "" });
  let left = 0;
  const leave = () => {
    left++;
  };
  assert.equal(await screen.request(leave), false);
  assert.equal(await screen.resolve("save"), false);
  assert.equal(left, 0);
  assert.equal(account.snapshot().dirty, true);
  account.change({ name: "new" });
  member.change({ name: "member" });
  await screen.request(leave);
  screen.cancel();
  assert.equal(left, 0);
  await screen.request(leave);
  await screen.resolve("save");
  assert.equal(left, 0);
  await screen.resolve("discard");
  assert.equal(left, 1);
  assert.equal(a.calls.writes + b.calls.writes, 1);
  assert.equal(await screen.resolve("save"), false);
  screen.dispose();
});
test("changes are scoped, coalesced and never overwrite edits, including on return", async () => {
  const a = catalog("members.Member"),
    feed = changeFeed(),
    screen = new RecordWorkspace(feed),
    other = new RecordWorkspace(feed);
  const one = await screen.open(a.view, 0),
    two = await other.open(a.view, 0),
    elsewhere = await other.open(a.view, 1);
  two.change({ name: "mine" });
  one.change({ name: "new" });
  await one.save();
  await tick();
  assert.equal(two.snapshot().draft?.name, "mine");
  assert.equal(two.snapshot().stale, true);
  assert.equal(elsewhere.snapshot().stale, false);
  assert.equal(a.calls.reads, 3);
  two.discard();
  await tick();
  assert.equal(two.snapshot().record?.name, "new");
  screen.dispose();
  other.announce("sync", [a.view.target(1)]);
  other.announce("sync", [a.view.target(1)]);
  await tick();
  assert.equal(a.calls.reads, 5);
  other.dispose();
});
test("actions use the bound command bus, respect primary ownership and reject stale targets", async () => {
  const a = catalog("billing.Payment"),
    b = catalog("access.Account"),
    w = new RecordWorkspace();
  const one = await w.open(a.view, 0),
    two = await w.open(b.view, 0);
  const pay = recordAction(a.view, {
    id: "approve",
    label: "Approve",
    primary: true,
    requiresNetwork: true,
    command: (r) => new Save(r),
  });
  const reset = recordAction(b.view, {
    id: "reset",
    label: "Reset",
    danger: true,
    primary: true,
    run: async () => true,
  });
  const yes = pay.offer(one.snapshot().record!)!,
    no = reset.offer(two.snapshot().record!)!;
  assert.equal(actionMenu([no, yes], yes.target).primary, yes);
  assert.equal(actionMenu([no]).primary, undefined);
  w.setOnline(false);
  assert.equal(await w.run(yes), false);
  w.setOnline(true);
  assert.deepEqual(await Promise.all([w.run(yes), w.run(yes)]), [true, false]);
  await tick();
  assert.equal(a.calls.writes, 1);
  assert.equal(one.snapshot().record?.version, 2);
  assert.equal(b.calls.reads, 1);
  assert.equal(await w.run(yes), false);
  w.dispose();
});
test("typed contributions keep stable order with optional contexts and reject duplicates", () => {
  const point = recordPoint<{ title: string }>("order");
  const price = point.add({ id: "price", title: "Amount", after: "items" }),
    lines = point.add({ id: "items", title: "Lines" });
  assert.deepEqual(
    point.collect([price, lines]).map((p) => p.title),
    ["Lines", "Amount"],
  );
  assert.deepEqual(point.collect([price]), [price.piece]);
  assert.throws(() => point.collect([price, price]), /Duplicate/);
});
test("filtered selection honours exclusions and refuses partial batches", async () => {
  const source = resource(
    fromRows([{ id: "a" }, { id: "b" }, { id: "c" }], { identity: "id" }),
  );
  const opts = {
    source,
    key: (row: { id: string }) => row.id,
    identity: "id" as const,
    limit: 2,
  };
  assert.deepEqual(await selectionKeys(chosen(["a", "c"]), opts), ["a", "c"]);
  assert.deepEqual(
    new Set(await selectionKeys(toggled(allMatching(undefined, 3), "b"), opts)),
    new Set(["a", "c"]),
  );
  await assert.rejects(selectionKeys(allMatching(undefined), opts), SelectionTooLarge);
});
test("a local receipt is not a cloud confirmation, stale replies do not leak into another user", async () => {
  const { RecordDelivery } = await import("@sincpro/mobile/records");
  const late = Promise.withResolvers<"delivered">();
  const delivery = new RecordDelivery({
    read: async (id) => (id === "old" ? late.promise : "pending"),
  });
  await delivery.track(undefined);
  assert.equal(delivery.snapshot().status, "local");
  const first = delivery.track("old");
  await delivery.track("new");
  late.resolve("delivered");
  await first;
  assert.equal(delivery.snapshot().status, "pending");
  delivery.dispose();
  assert.equal(delivery.snapshot().id, undefined);
});
test("related resources invalidate even without an editor; a failed command does not broadcast", async () => {
  const { view } = catalog("sales.Order"),
    w = new RecordWorkspace();
  let count = 0;
  const off = w.watch(view.entity, () => count++);
  w.refresh();
  await tick();
  assert.equal(count, 1);
  const bad = recordAction(view, {
    id: "refuse",
    label: "Refuse",
    run: () => {
      throw new StaleAggregate("changed");
    },
    affects: (r) => [view.target(r.id)],
  });
  assert.equal(await w.run(bad.offer({ id: 1, name: "stale", version: 1 })!), false);
  await tick();
  assert.equal(w.snapshot().problem?.failure.kind, "conflict");
  assert.equal(count, 1);
  off();
  w.dispose();
});
test("a service supplies the same paged list and versioned session, including cancellation", async () => {
  const { recordsFromService } = await import("@sincpro/mobile/records");
  const row = { id: 0, name: "first", version: 3 };
  const records = recordsFromService<Row, number, { name: string }>("users", {
    key: (r) => r.id,
    draft: (r) => ({ name: r.name }),
    read: async (id, signal) => {
      signal?.throwIfAborted();
      return { ...row, id };
    },
    search: async (q, signal) =>
      resource(fromRows([row], { identity: "id" })).page(q, signal),
    write: async (original, patch) => ({
      ...original,
      ...patch,
      version: original.version + 1,
    }),
  });
  assert.deepEqual((await records.list().page({})).rows, [row]);
  const w = new RecordWorkspace(),
    editor = await w.open(recordView("users.User", records), 0);
  editor.change({ name: "saved" });
  await editor.save();
  assert.equal(editor.snapshot().record?.version, 4);
  await assert.rejects(records.read(0, AbortSignal.abort()));
  w.dispose();
});
test("the guard serializes async exits and stops a stale offer after a refresh failure", async () => {
  const a = catalog("orders.Order"),
    w = new RecordWorkspace(),
    session = await w.open(a.view, 0);
  const go = Promise.withResolvers<void>();
  const first = w.request(() => go.promise);
  assert.equal(await w.request(() => {}), false);
  go.resolve();
  assert.equal(await first, true);
  const approve = recordAction(a.view, {
    id: "approve",
    label: "Approve",
    run: () => true,
  }).offer(session.snapshot().record!)!;
  a.rows.delete(0);
  await session.invalidate();
  assert.equal(w.available(approve), false);
  w.dispose();
});
test("folding releases clean readers but keeps the dirty one until the exit decision", async () => {
  const { view, calls } = catalog("people.Member"),
    w = new RecordWorkspace();
  const first = w.mount(view, 0),
    second = w.mount(view, 0);
  await tick();
  first();
  await tick();
  assert.equal(calls.reads, 1);
  const reader = w.reading(view, 0)!;
  reader.change({ name: "keep" });
  second();
  await tick();
  assert.equal(w.reading(view, 0), reader);
  const third = w.mount(view, 0);
  await tick();
  assert.equal(reader.snapshot().draft?.name, "keep");
  reader.discard();
  third();
  await tick();
  assert.equal(w.reading(view, 0), undefined);
  w.dispose();
});
test("selection cancels even for explicit keys, guards a dropped filter and refuses duplicates", async () => {
  const rows = [{ id: "1" }, { id: "2" }],
    opts = { key: (r: { id: string }) => r.id, identity: "id" as const, limit: 100 };
  const source = resource(fromRows(rows, { identity: "id" })),
    page = await source.page({});
  await assert.rejects(
    selectionKeys(chosen(["1"]), { ...opts, source, signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  await assert.rejects(
    selectionKeys(allMatching(undefined), {
      ...opts,
      source: resource(async () => ({ ...page, rows: [rows[0], rows[0]] })),
    }),
    /Duplicate/,
  );
  await assert.rejects(
    selectionKeys(allMatching(undefined), {
      ...opts,
      source: resource(async () => ({
        ...page,
        dropped: [{ field: "id", reason: "unknown_field" as const }],
      })),
    }),
    /filter/,
  );
});
test("queue events win over a late read, unsubscribe on user switch and recovery is explicit", async () => {
  const { RecordDelivery } = await import("@sincpro/mobile/records");
  const late = Promise.withResolvers<"pending">();
  let off = 0;
  const d = new RecordDelivery({
    read: async (id) => {
      if (id === "other") throw new Error("io");
      return late.promise;
    },
    follow(id, receive) {
      if (id === "a") receive("conflict");
      return () => {
        off++;
      };
    },
  });
  const active = d.track("a");
  late.resolve("pending");
  await active;
  assert.equal(d.snapshot().status, "conflict");
  await d.track("other");
  assert.equal(off, 1);
  assert.equal(d.snapshot().status, "unknown");
  assert.ok(d.snapshot().error);
  d.dispose();
  assert.equal(off, 2);
});

test("observers see the action enabled again after saving from the shared review sheet", async () => {
  const { view } = catalog("members.Member"),
    w = new RecordWorkspace();
  const reader = await w.open(view, 0);
  const edit = recordAction(view, { id: "edit", label: "Edit", run: () => true });
  let enabled = false;
  w.subscribe(() =>
    queueMicrotask(() => {
      enabled = w.available(edit.offer(reader.snapshot().record!)!);
    }),
  );
  reader.change({ name: "Ana" });
  await w.request(() => {});
  await w.resolve("save");
  assert.equal(enabled, true);
  w.dispose();
});

test("reciprocal placement declarations agree while precedence cycles fail", () => {
  const point = recordPoint<{ title: string }>("items");
  const a = point.add({ id: "a", before: "b", title: "A" });
  const b = point.add({ id: "b", after: "a", title: "B" });
  assert.deepEqual(
    point.collect([b, a]).map((p) => p.id),
    ["a", "b"],
  );
  assert.throws(
    () => point.collect([a, point.add({ id: "b", before: "a", title: "B" })]),
    /Circular/,
  );
});
test("disposing from a synchronous receipt notification releases the pending registration", async () => {
  const { RecordDelivery } = await import("@sincpro/mobile/records");
  let off = 0,
    reads = 0;
  const d = new RecordDelivery({
    read: async () => {
      reads++;
      return "pending";
    },
    follow(_, receive) {
      receive("rejected");
      return () => {
        off++;
      };
    },
  });
  d.subscribe(() => {
    if (d.snapshot().status === "rejected") d.dispose();
  });
  await d.track("first");
  assert.equal(off, 1);
  assert.equal(reads, 0);
  assert.equal(d.snapshot().status, "local");
});
test("a pre-save refresh cannot replace an entity updated in place", async () => {
  const { view } = catalog("users.Member"),
    w = new RecordWorkspace();
  const editor = await w.open(view, 0);
  const late = Promise.withResolvers<Row>();
  view.records.read = () => late.promise;
  view.records.write = async (row, draft) => {
    row.name = draft.name;
    row.version++;
    return row;
  };
  const refreshing = editor.invalidate();
  editor.change({ name: "new" });
  assert.equal(await editor.save(), true);
  late.resolve({ id: 0, name: "old", version: 1 });
  await refreshing;
  assert.equal(editor.snapshot().record?.version, 2);
  w.dispose();
});
test("a change during a pending save is reconciled before allowing another action", async () => {
  const { view, rows } = catalog("users.Member"),
    w = new RecordWorkspace();
  const editor = await w.open(view, 0);
  const delayed = Promise.withResolvers<Row>();
  view.records.write = () => delayed.promise;
  editor.change({ name: "second" });
  const saving = editor.save();
  rows.set(0, { id: 0, name: "third", version: 3 });
  await editor.invalidate();
  delayed.resolve({ id: 0, name: "second", version: 2 });
  await saving;
  await tick();
  assert.equal(editor.snapshot().record?.version, 3);
  assert.equal(editor.snapshot().stale, false);
  w.dispose();
});
test("the initiating screen can unmount while another still needs the commit", async () => {
  const { view } = catalog("billing.Payment"),
    feed = changeFeed(),
    reader = new RecordWorkspace(feed);
  let count = 0;
  reader.watch(view.entity, () => count++);
  const first = new RecordWorkspace(feed),
    editor = await first.open(view, 0);
  const delayed = Promise.withResolvers<Row>();
  view.records.write = () => delayed.promise;
  editor.change({ name: "second" });
  const saving = editor.save();
  first.dispose();
  delayed.resolve({ id: 0, name: "second", version: 2 });
  await saving;
  await tick();
  assert.equal(count, 1);
  const second = new RecordWorkspace(feed),
    finish = Promise.withResolvers<void>();
  const action = recordAction(view, {
    id: "post",
    label: "Post",
    run: () => finish.promise,
    affects: (r) => [view.target(r.id)],
  });
  const running = second.run(action.offer({ id: 0, name: "second", version: 2 })!);
  second.dispose();
  finish.resolve();
  await running;
  await tick();
  assert.equal(count, 2);
  reader.dispose();
});
test("a confirmation cannot authorize a replacement callback or different terms", async () => {
  const { sameOffer } = await import("@sincpro/mobile/records");
  const { view } = catalog("payments.Payment");
  const row = { id: 0, name: "April", version: 1 };
  const spec = {
    id: "approve",
    label: "Approve",
    confirm: (r: Row) => r.name,
    run: () => true,
  };
  const action = recordAction(view, spec),
    offered = action.offer(row)!;
  assert.equal(sameOffer(offered, action.offer(row)!), true);
  assert.equal(
    sameOffer(offered, recordAction(view, { ...spec, run: () => false }).offer(row)!),
    false,
  );
  row.name = "July";
  assert.equal(offered.current(), false);
  assert.equal(sameOffer(offered, action.offer(row)!), false);
});

test("an action can use a different bounded context from the editor", async () => {
  const read = catalog("payments.Payment"),
    write = catalog("billing.Actions");
  const screen = new RecordWorkspace(),
    editor = await screen.open(read.view, 0);
  const action = recordAction(read.view, {
    id: "post",
    label: "Post",
    bus: write.view.records.bus,
    command: (r) => new Save(r),
  });
  assert.equal(await screen.run(action.offer(editor.snapshot().record!)!), true);
  assert.equal(write.calls.writes, 1);
  assert.equal(read.calls.writes, 0);
  screen.dispose();
});

test("discard after a refused save reconciles the refresh it interrupted", async () => {
  const { view } = catalog("people.Member"),
    w = new RecordWorkspace();
  const editor = await w.open(view, 0);
  const late = Promise.withResolvers<Row>();
  let reads = 0;
  view.records.read = async () =>
    ++reads === 1 ? late.promise : { id: 0, name: "current", version: 3 };
  view.records.write = async () => {
    throw new StaleAggregate("outdated");
  };
  const pending = editor.invalidate();
  editor.change({ name: "draft" });
  assert.equal(await editor.save(), false);
  late.resolve({ id: 0, name: "outdated", version: 2 });
  await pending;
  assert.equal(editor.snapshot().stale, true);
  assert.equal(editor.snapshot().draft?.name, "draft");
  editor.discard();
  await tick();
  assert.equal(editor.snapshot().record?.version, 3);
  assert.equal(reads, 2);
  assert.equal(editor.snapshot().stale, false);
  w.dispose();
});

test("a change blocks the old offer immediately and throughout the background read", async () => {
  const { view } = catalog("people.Member"),
    w = new RecordWorkspace();
  const reader = await w.open(view, 0),
    late = Promise.withResolvers<Row>();
  const offer = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => true,
  }).offer(reader.snapshot().record!)!;
  view.records.read = () => late.promise;
  w.announce("edit", [view.target(0)]);
  assert.equal(w.available(offer), false);
  await tick();
  assert.equal(await w.run(offer), false);
  late.resolve({ id: 0, name: "fresh", version: 2 });
  await tick();
  assert.equal(w.available(offer), false);
  assert.equal(reader.snapshot().record?.version, 2);
  w.dispose();
});
test("a notification during discard and reload must survive the older read", async () => {
  const { view } = catalog("people.Member"),
    w = new RecordWorkspace();
  const reader = await w.open(view, 0),
    late = Promise.withResolvers<Row>();
  let reads = 0;
  view.records.read = async () =>
    ++reads === 1 ? late.promise : { id: 0, name: "latest", version: 3 };
  reader.change({ name: "mine" });
  await reader.reload();
  const reloading = reader.resolve("discard");
  await reader.invalidate();
  late.resolve({ id: 0, name: "superseded", version: 2 });
  await reloading;
  await tick();
  assert.equal(reader.snapshot().record?.version, 3);
  assert.equal(reader.snapshot().stale, false);
  assert.equal(reads, 2);
  w.dispose();
});

test("a deferred refresh retries a failed clean reload once and keeps a failed dirty reload intact", async () => {
  for (const dirty of [false, true]) {
    const { view } = catalog("people.Member"),
      w = new RecordWorkspace();
    const reader = await w.open(view, 0),
      late = Promise.withResolvers<Row>();
    let reads = 0;
    view.records.read = async () =>
      ++reads === 1 ? late.promise : { id: 0, name: "new", version: 2 };
    if (dirty) {
      reader.change({ name: "keep" });
      await reader.reload();
    }
    const loading = dirty ? reader.resolve("discard") : reader.reload();
    await reader.invalidate();
    await reader.invalidate();
    late.reject(new Error("timeout"));
    await loading;
    await tick();
    assert.equal(reader.snapshot().status, "ready");
    assert.equal(reader.snapshot().draft?.name, dirty ? "keep" : "new");
    assert.equal(reader.snapshot().dirty, dirty);
    assert.equal(reads, dirty ? 1 : 2);
    w.dispose();
  }
});
test("editing back to baseline replays a deferred invalidation even if a prior read is outstanding", async () => {
  for (const pending of [true, false]) {
    const { view } = catalog("people.Member"),
      w = new RecordWorkspace();
    const reader = await w.open(view, 0),
      late = Promise.withResolvers<Row>();
    let reads = 0;
    view.records.read = async () =>
      pending && ++reads === 1 ? late.promise : { id: 0, name: "latest", version: 3 };
    const old = pending ? reader.invalidate() : undefined;
    reader.change({ name: "draft" });
    await reader.invalidate();
    reader.change({ name: "people.Member" });
    late.resolve({ id: 0, name: "old", version: 2 });
    await old;
    await tick();
    assert.equal(reader.snapshot().record?.version, 3);
    assert.equal(reader.snapshot().stale, false);
    w.dispose();
  }
});

test("a list confirmation expires on a matching notice before the replacement page arrives", async () => {
  const { view } = catalog("billing.Payment"),
    feed = changeFeed(),
    w = new RecordWorkspace(feed);
  let writes = 0;
  const approve = recordAction(view, {
    id: "approve",
    label: "Approve",
    confirm: (r) => r.name,
    run: () => {
      writes++;
    },
  });
  const row = { id: 0, name: "old", version: 1 },
    old = approve.offer(row)!,
    other = approve.offer({ ...row, id: 1 })!;
  const release = w.watchOffers([old, other]);
  feed.announce({
    operation: "paid",
    entities: [view.entity],
    keys: { [view.entity]: ["0"] },
  });
  assert.equal(await w.run(old), false);
  assert.equal(writes, 0);
  assert.equal(w.available(other), true);
  release();
  const fresh = approve.offer({ ...row, version: 2, name: "new" })!;
  const off = w.watchOffers([fresh]);
  assert.equal(w.available(approve.offer(row)!), false);
  assert.equal(await w.run(fresh), true);
  assert.equal(writes, 1);
  feed.announce({ operation: "all", entities: [view.entity], keys: {} });
  assert.equal(w.available(fresh), false);
  off();
  w.dispose();
});
test("a throwing ChangeFeed subscriber cannot change the outcome of a save", async () => {
  const { view } = catalog("people.Member"),
    feed = changeFeed(),
    w = new RecordWorkspace(feed);
  const off = feed.follow(() => {
    throw new Error("view failed");
  });
  const reader = await w.open(view, 0);
  let accepted = 0;
  reader.change({ name: "saved" });
  assert.equal(await reader.save(() => accepted++), true);
  assert.equal(accepted, 1);
  assert.equal(reader.snapshot().dirty, false);
  off();
  w.dispose();
});

test("a matching change still expires list confirmation when its last reader unmounts", async () => {
  const { view } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const unmount = w.mount(view, 0);
  await tick();
  const reader = w.reading(view, 0)!;
  const row = reader.snapshot().record!;
  const approve = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  const old = approve.offer(row)!;
  const release = w.watchOffers([old]);
  unmount();
  w.announce("changed", [view.target(0)]);
  await tick();
  assert.equal(w.reading(view, 0), undefined);
  assert.equal(await w.run(old), false);
  assert.equal(w.available(approve.offer(row)!), false);
  assert.equal(w.available(approve.offer({ ...row, version: 2 })!), true);
  release();
  w.dispose();
});
test("an editor that saves in place can still offer actions on its accepted snapshot", async () => {
  const { view } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const editor = await w.open(view, 0);
  view.records.write = async (row, draft) => {
    row.name = draft.name;
    row.version++;
    return row;
  };
  const approve = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  const old = approve.offer(editor.snapshot().record!)!;
  const release = w.watchOffers([old]);
  editor.change({ name: "new" });
  await editor.save();
  assert.equal(w.available(old), false);
  assert.equal(w.available(approve.offer(editor.snapshot().record!)!), true);
  release();
  w.dispose();
});

test("an unchanged rerender preserves consent until the next write, including in-place saves", async () => {
  const { view } = catalog("people.Member"),
    w = new RecordWorkspace();
  const editor = await w.open(view, 0),
    row = editor.snapshot().record!;
  const action = recordAction(view, {
    id: "approve",
    label: "Approve",
    confirm: () => "Approved?",
    run: () => true,
  });
  const original = action.offer(row)!,
    replacement = action.offer(row)!;
  const release = w.watchOffers([original]);
  release();
  const stop = w.watchOffers([replacement]);
  await tick();
  assert.equal(w.available(original), true);
  let enabled = false;
  const off = w.subscribe(() => {
    enabled = w.available(replacement);
  });
  view.records.write = async (row, draft) => {
    row.name = draft.name;
    row.version++;
    return row;
  };
  editor.change({ name: "new" });
  await editor.save();
  assert.equal(enabled, false);
  assert.equal(await w.run(original), false);
  assert.equal(w.available(action.offer(row)!), true);
  off();
  stop();
  w.dispose();
});
test("resume invalidates list-only confirmations before the page reloads", async () => {
  const { view } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const row = { id: 0, name: "old", version: 1 };
  const action = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  const offer = action.offer(row)!;
  const stop = w.watchOffers([offer]);
  w.refresh();
  assert.equal(await w.run(offer), false);
  assert.equal(w.available(action.offer(row)!), false);
  assert.equal(w.available(action.offer({ ...row, version: 2 })!), true);
  stop();
  w.dispose();
});
test("an old conflict does not invalidate an editor that opened during the action", async () => {
  const { view } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const unmount = w.mount(view, 0);
  await tick();
  const deferred = Promise.withResolvers<void>();
  const action = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => deferred.promise,
  });
  const run = w.run(action.offer(w.reading(view, 0)!.snapshot().record!)!);
  unmount();
  await tick();
  const next = await w.open(view, 0);
  next.change({ name: "keep" });
  deferred.reject(new StaleAggregate("old"));
  assert.equal(await run, false);
  assert.equal(next.snapshot().stale, false);
  assert.equal(next.snapshot().draft?.name, "keep");
  w.dispose();
});

test("memoized offers survive a gap only if their target stayed current", async () => {
  const { view, rows } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const action = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  const offer = action.offer(rows.get(0)!)!;
  w.watchOffers([offer])();
  await tick();
  w.announce("changed", [view.target(1)]);
  const again = w.watchOffers([offer]);
  assert.equal(w.available(offer), true);
  assert.equal(await w.run(offer), true);
  again();
  w.dispose();
});

for (const scope of ["record", "entity", "refresh"]) {
  test("a " + scope + " change during a gap invalidates a memoized offer", async () => {
    const { view, rows } = catalog("billing.Payment"),
      w = new RecordWorkspace();
    const action = recordAction(view, { id: "approve", label: "Approve", run: () => true });
    const offer = action.offer(rows.get(0)!)!;
    w.watchOffers([offer])();
    await tick();
    if (scope === "record") w.announce("changed", [view.target(0)]);
    else if (scope === "entity")
      w.changes.announce({ operation: "changed", entities: [view.entity], keys: {} });
    else w.refresh();
    const fresh = action.offer({ id: 0, name: "new", version: 2 })!;
    const stop = w.watchOffers([fresh, offer]);
    assert.equal(await w.run(offer), false);
    assert.equal(w.available(fresh), true);
    stop();
    w.dispose();
  });
}

for (const choice of ["save", "discard"] as const) {
  test("a folded draft releases its record after " + choice, async () => {
    const { view, rows } = catalog("people.Member"),
      w = new RecordWorkspace();
    const fold = w.mount(view, 0);
    await tick();
    const reader = w.reading(view, 0)!;
    reader.change({ name: "" });
    fold();
    await tick();
    assert.equal(await w.request(() => {}), false);
    assert.equal(await w.resolve("save"), false);
    await tick();
    assert.equal(w.reading(view, 0), reader);
    reader.change({ name: "new" });
    await w.request(() => {});
    assert.equal(await w.resolve(choice), true);
    await tick();
    assert.equal(w.reading(view, 0), undefined);
    const action = recordAction(view, { id: "call", label: "Call", run: () => true });
    assert.equal(w.available(action.offer({ ...rows.get(0)! })!), true);
    w.dispose();
  });
}

test("concurrent failures survive unrelated actions and dismissals, successful retry removes its own", async () => {
  const { view, rows } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const a = Promise.withResolvers<void>(),
    b = Promise.withResolvers<void>();
  let retry = false;
  const approve = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: (row) => (retry ? undefined : row.id === 0 ? a.promise : b.promise),
  });
  const first = approve.offer(rows.get(0)!)!,
    second = approve.offer(rows.get(1)!)!;
  const one = w.run(first),
    two = w.run(second);
  b.reject(new StaleAggregate("changed"));
  assert.equal(await two, false);
  const conflict = w.snapshot().problem!;
  a.reject(new Error("unavailable"));
  assert.equal(await one, false);
  assert.equal(w.snapshot().problem, conflict);
  assert.equal(conflict.failure.kind, "conflict");
  assert.equal(conflict.label, "Approve");
  assert.deepEqual(
    w.snapshot().problems.map((p) => p.target.key),
    [1, 0],
  );
  const share = recordAction(view, {
    id: "share",
    label: "Share",
    run: () => true,
    affects: () => [],
  });
  assert.equal(await w.run(share.offer(rows.get(1)!)!), true);
  assert.equal(w.snapshot().problem, conflict);
  retry = true;
  assert.equal(await w.run(first), true);
  assert.deepEqual(w.snapshot().problems, [conflict]);
  w.clearProblem();
  assert.equal(w.snapshot().problem, undefined);
  w.dispose();
});

test("closing an older banner cannot dismiss a newer failure or another record", async () => {
  const { view, rows } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const action = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => {
      throw new Error("unavailable");
    },
  });
  const first = action.offer(rows.get(0)!)!;
  await w.run(first);
  const old = w.snapshot().problem!;
  await w.run(action.offer(rows.get(1)!)!);
  await w.run(first);
  w.clearProblem(old);
  assert.equal(w.snapshot().problems.length, 2);
  w.clearProblem();
  assert.equal(w.snapshot().problem?.target.key, 1);
  w.dispose();
});

test("a list subscriber sees restored consent even if a new action is registered first", async () => {
  const { view, rows } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const row = rows.get(0)!;
  const approve = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  const share = recordAction(view, { id: "share", label: "Share", run: () => true });
  const offer = approve.offer(row)!;
  w.watchOffers([offer])();
  await tick();
  let enabled = w.available(offer);
  assert.equal(enabled, false);
  const off = w.subscribe(() => {
    enabled = w.available(offer);
  });
  const stop = w.watchOffers([share.offer(row)!, offer]);
  assert.equal(enabled, true);
  off();
  stop();
  w.dispose();
});

test("remounting before cleanup and standalone sessions both retain their reader", async () => {
  const { view } = catalog("people.Member"),
    w = new RecordWorkspace();
  const standalone = await w.open(view, 1);
  const fold = w.mount(view, 0);
  await tick();
  const reader = w.reading(view, 0)!;
  reader.change({ name: "pending" });
  fold();
  await tick();
  reader.discard();
  const close = w.mount(view, 0);
  await tick();
  assert.equal(w.reading(view, 0), reader);
  assert.equal(w.reading(view, 1), standalone);
  close();
  await tick();
  assert.equal(w.reading(view, 0), undefined);
  w.dispose();
});

test("separate registrations restore only the action presented again", async () => {
  const { view, rows } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const row = rows.get(0)!;
  const approve = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => true,
  }).offer(row)!;
  const share = recordAction(view, { id: "share", label: "Share", run: () => true }).offer(
    row,
  )!;
  w.watchOffers([approve])();
  await tick();
  let enabled = w.available(approve);
  const off = w.subscribe(() => {
    enabled = w.available(approve);
  });
  const stopShare = w.watchOffers([share]);
  assert.equal(await w.run(approve), false);
  const stopApprove = w.watchOffers([approve]);
  assert.equal(enabled, true);
  stopApprove();
  await tick();
  assert.equal(await w.run(approve), false);
  assert.equal(w.available(share), true);
  off();
  stopShare();
  w.dispose();
});

test("a new offer cannot reauthorize a detached row after a change", async () => {
  const { view, rows } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const action = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  const row = rows.get(0)!;
  w.watchOffers([action.offer(row)!])();
  await tick();
  w.announce("changed", [view.target(0)]);
  const next = action.offer(row)!;
  assert.equal(w.available(next), false);
  const stop = w.watchOffers([next]);
  assert.equal(await w.run(next), false);
  stop();
  w.dispose();
});

test("folded save rejects an unwatched cached version but accepts a fresh list instance", async () => {
  const { view, rows } = catalog("billing.Payment"),
    w = new RecordWorkspace();
  const cached = { ...rows.get(0)! };
  const fold = w.mount(view, 0);
  await tick();
  w.reading(view, 0)!.change({ name: "new" });
  fold();
  await tick();
  await w.request(() => {});
  await w.resolve("save");
  await tick();
  const action = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  const old = action.offer(cached)!;
  const stop = w.watchOffers([old]);
  assert.equal(await w.run(old), false);
  assert.equal(w.available(action.offer({ ...rows.get(0)! })!), true);
  assert.equal(w.available(action.offer({ ...cached, version: 3 })!), true);
  stop();
  w.dispose();
});

for (const choice of ["save", "discard"] as const) {
  test("a resumed workflow can reacquire its folded editor after " + choice, async () => {
    const { view } = catalog("billing.Payment"),
      w = new RecordWorkspace();
    const fold = w.mount(view, 0);
    await tick();
    const reader = w.reading(view, 0)!;
    reader.change({ name: "new" });
    fold();
    await tick();
    await w.request(async () => {
      const resumed = await w.open(view, 0);
      await tick();
      assert.equal(resumed.snapshot().status, "ready");
      assert.equal(w.reading(view, 0), resumed);
    });
    assert.equal(await w.resolve(choice), true);
    w.dispose();
  });
}

test("actions in different menus can reuse a string id without dismissing each other's failures", async () => {
  const { view, rows } = catalog("people.Member"),
    w = new RecordWorkspace();
  let retry = false;
  const first = recordAction(view, {
    id: "send",
    label: "Send mail",
    run: () => {
      throw new Error("mail");
    },
  });
  const second = recordAction(view, {
    id: "send",
    label: "Send SMS",
    run: () => {
      if (!retry) throw new Error("sms");
    },
  });
  const row = rows.get(0)!;
  await w.run(first.offer(row)!);
  await w.run(second.offer(row)!);
  assert.deepEqual(
    w.snapshot().problems.map((p) => p.label),
    ["Send mail", "Send SMS"],
  );
  retry = true;
  await w.run(second.offer(row)!);
  assert.deepEqual(
    w.snapshot().problems.map((p) => p.label),
    ["Send mail"],
  );
  w.dispose();
});

test("a committed row still expires on a later notice after its editor unmounts", async () => {
  const { view } = catalog("people.Member"),
    w = new RecordWorkspace();
  const fold = w.mount(view, 0);
  await tick();
  const reader = w.reading(view, 0)!;
  reader.change({ name: "next" });
  await reader.save();
  const accepted = reader.snapshot().record!;
  fold();
  await tick();
  const action = recordAction(view, { id: "approve", label: "Approve", run: () => true });
  assert.equal(w.available(action.offer(accepted)!), true);
  w.announce("changed", [view.target(0)]);
  assert.equal(w.available(action.offer(accepted)!), false);
  w.dispose();
});

for (const outcome of ["success", "failure", "before regrant", "logout"] as const) {
  test(`a revoked payment retains the action lock and outcome within its own flow: ${outcome}`, async () => {
    const runtime = createRuntime();
    const enabled = defineState("allowed", () => true);
    const screen = defineScreen<number>("payment", { allowed: (r) => r.get(enabled) });
    const composer = createMobileComposer({
      router: memoryRouter(),
      runtime,
      modules: [{ id: "billing", screens: [screen.bind()] }],
    });
    const { view, rows } = catalog("billing.Payment");
    const scope = new RecordActionScope(runtime.signal);
    function open() {
      const visit = composer.open(screen, 0);
      const workspace = new RecordWorkspace(runtime.changes, scope);
      visit.signal.addEventListener("abort", () => workspace.dispose());
      return workspace;
    }
    const first = open();
    const pending = Promise.withResolvers<void>();
    let attempts = 0;
    const action = recordAction(view, {
      id: "approve",
      label: "Approve",
      run: () => (++attempts === 1 ? pending.promise : undefined),
      affects: () => [view.target(0)],
    });
    const offer = action.offer(rows.get(0)!)!;
    const result = first.run(offer);
    runtime.set(enabled, false);
    assert.equal(first.available(offer), false);
    if (outcome === "before regrant") {
      pending.reject(new StaleAggregate("changed"));
      assert.equal(await result, false);
    }
    runtime.set(enabled, true);
    const next = open();
    const reader = await next.open(view, 0);
    const unrelated = new RecordWorkspace(runtime.changes);
    assert.equal(unrelated.available(offer), true);
    unrelated.dispose();
    if (outcome !== "before regrant") {
      assert.equal(next.snapshot().running.length, 1);
      assert.equal(await next.run(offer), false);
      assert.equal(next.available(action.offer(rows.get(1)!)!), true);
      assert.equal(await next.request(() => {}), true);
      assert.equal(attempts, 1);
      if (outcome === "logout") {
        runtime.dispose();
        pending.reject(new Error("late"));
        assert.equal(await result, false);
        assert.equal(scope.snapshot().problems.length, 0);
        assert.equal(scope.snapshot().running.length, 0);
        return;
      }
      if (outcome === "success") {
        rows.set(0, { ...rows.get(0)!, version: 2 });
        pending.resolve();
        assert.equal(await result, true);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(reader.snapshot().record?.version, 2);
        assert.equal(next.snapshot().problem, undefined);
      } else {
        rows.set(0, { ...rows.get(0)!, version: 2 });
        pending.reject(new StaleAggregate("changed"));
        assert.equal(await result, false);
      }
    }
    assert.deepEqual(next.snapshot().running, []);
    if (outcome !== "success") {
      assert.equal(next.snapshot().problem?.failure.kind, "conflict");
      assert.equal(next.snapshot().problem?.error, undefined);
      await new Promise((resolve) => setImmediate(resolve));
      if (outcome === "failure") assert.equal(reader.snapshot().record?.version, 2);
      assert.equal(await next.run(action.offer(reader.snapshot().record!)!), true);
      assert.equal(next.snapshot().problem, undefined);
      assert.equal(attempts, 2);
    }
    runtime.dispose();
  });
}

test("disposing a revoked view detaches its observers and forbids clearing the new view's feedback", async () => {
  const account = new AbortController();
  const scope = new RecordActionScope(account.signal);
  const first = new RecordWorkspace(undefined, scope);
  const second = new RecordWorkspace(first.changes, scope);
  const { view, rows } = catalog("billing.Payment");
  const action = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => {
      throw new Error("offline");
    },
  });
  let late = 0;
  first.subscribe(() => late++);
  first.dispose();
  const changes: number[] = [];
  second.subscribe(() => changes.push(second.snapshot().running.length));
  assert.equal(await second.run(action.offer(rows.get(1)!)!), false);
  assert.equal(late, 0);
  assert.equal(first.snapshot().problem, undefined);
  assert.equal(changes[0], 1);
  assert.equal(changes.at(-1), 0);
  first.clearProblem();
  assert.equal(second.snapshot().problem?.actionId, "approve");
  account.abort();
  assert.deepEqual(second.snapshot().problems, []);
  assert.equal(await second.run(action.offer(rows.get(0)!)!), false);
  second.dispose();
});

test("the imperative API releases the target even if the last snapshot was taken while busy", async () => {
  const { view, rows } = catalog("billing.Payment");
  const workspace = new RecordWorkspace();
  const action = recordAction(view, { id: "send", label: "Send", run: () => true });
  const offer = action.offer(rows.get(0)!)!;
  const result = workspace.run(offer);
  const busy = workspace.snapshot();
  assert.equal(busy.running.length, 1);
  assert.equal(await result, true);
  assert.equal(workspace.available(offer), true);
  assert.equal(workspace.available(offer, busy), false);
  workspace.dispose();
});

test("a successful command after account disposal does not notify a reused feed", async () => {
  const account = new AbortController();
  const scope = new RecordActionScope(account.signal);
  const workspace = new RecordWorkspace(undefined, scope);
  const { view, rows } = catalog("billing.Payment");
  const done = Promise.withResolvers<void>();
  const action = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => done.promise,
    affects: (row) => [view.target(row.id)],
  });
  let changes = 0;
  const off = workspace.changes.follow(() => changes++);
  const result = workspace.run(action.offer(rows.get(0)!)!);
  workspace.dispose();
  account.abort();
  done.resolve();
  assert.equal(await result, true);
  assert.equal(changes, 0);
  off();
});

test("a late conflict expires just the matching successor row and reloads its list without announcing a commit", async () => {
  const { view, rows } = catalog("billing.Payment");
  const account = new AbortController();
  const scope = new RecordActionScope(account.signal);
  const origin = new RecordWorkspace(undefined, scope);
  const pending = Promise.withResolvers<void>();
  const action = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => pending.promise,
  });
  const row = rows.get(0)!;
  const result = origin.run(action.offer(row)!);
  origin.dispose();
  const list = new RecordWorkspace(origin.changes, scope);
  const original = action.offer(row)!;
  const other = action.offer(rows.get(1)!)!;
  const release = list.watchOffers([original, other]);
  let reloads = 0;
  let announcements = 0;
  const stop = list.changes.follow(() => announcements++);
  list.watch(view.entity, () => reloads++);
  list.watch("people.Member", () => (reloads += 10));
  pending.reject(new StaleAggregate("changed"));
  assert.equal(await result, false);
  await tick();
  assert.equal(list.available(original), false);
  assert.equal(list.available(action.offer(row)!), false);
  assert.equal(list.available(other), true);
  assert.equal(list.available(action.offer({ ...row, version: 2 })!), true);
  assert.equal(reloads, 1);
  assert.equal(announcements, 0);
  release();
  stop();
  list.dispose();
  account.abort();
});

test("a successor with local edits defers the conflict read until the draft is clean", async () => {
  const { view, rows, calls } = catalog("billing.Payment");
  const account = new AbortController();
  const scope = new RecordActionScope(account.signal);
  const origin = new RecordWorkspace(undefined, scope);
  const successor = new RecordWorkspace(origin.changes, scope);
  const editor = await successor.open(view, 0);
  editor.change({ name: "keep" });
  const action = recordAction(view, {
    id: "approve",
    label: "Approve",
    run: () => {
      throw new StaleAggregate("changed");
    },
  });
  const row = rows.get(0)!;
  rows.set(0, { ...row, version: 2 });
  assert.equal(await origin.run(action.offer(row)!), false);
  await tick();
  assert.equal(editor.snapshot().draft?.name, "keep");
  assert.equal(editor.snapshot().stale, true);
  assert.equal(calls.reads, 1);
  editor.discard();
  await tick();
  assert.equal(calls.reads, 2);
  assert.equal(editor.snapshot().record?.version, 2);
  origin.dispose();
  successor.dispose();
  account.abort();
});

test("a list conflict expires the owner's offer and reloads only lists for that entity", async () => {
  const { view, rows } = catalog("billing.Payment");
  const owner = new RecordWorkspace();
  const action = recordAction(view, {
    id: "remove",
    label: "Remove",
    run: () => {
      throw new StaleAggregate("changed");
    },
  });
  const row = rows.get(0)!;
  const stale = action.offer(row)!;
  const release = owner.watchOffers([stale]);
  const reads: string[] = [];
  owner.watch(view.entity, () => reads.push("payments"));
  owner.watch("people.Member", () => reads.push("members"));
  assert.equal(await owner.run(stale), false);
  await tick();
  assert.equal(owner.available(stale), false);
  assert.equal(owner.available(action.offer(row)!), false);
  assert.deepEqual(reads, ["payments"]);
  release();
  owner.dispose();
});

test("a scoped conflict preserves key types even though feed invalidations are textual", async () => {
  const { view, rows } = catalog("billing.Payment");
  const account = new AbortController();
  const scope = new RecordActionScope(account.signal);
  const origin = new RecordWorkspace(undefined, scope);
  const list = new RecordWorkspace(origin.changes, scope);
  const action = recordAction(view, {
    id: "remove",
    label: "Remove",
    run: () => {
      throw new StaleAggregate("changed");
    },
  });
  const numeric = action.offer(rows.get(0)!)!;
  const textAction = recordAction(
    { ...view, records: { bus: view.records.bus, key: (row: Row) => String(row.id) } },
    { id: "remove", label: "Remove", run: () => true },
  );
  const text = textAction.offer(rows.get(0)!)!;
  const release = list.watchOffers([numeric, text]);
  assert.equal(await origin.run(numeric), false);
  assert.equal(list.available(numeric), false);
  assert.equal(list.available(text), true);
  origin.announce("refresh", [numeric.target]);
  assert.equal(list.available(text), false);
  release();
  list.dispose();
  origin.dispose();
  account.abort();
});
