import assert from "node:assert/strict";
import test from "node:test";

import {
  allMatching,
  BoundedContext,
  changeFeed,
  chosen,
  Command,
  Feature,
  SelectionTooLarge,
  toggled,
} from "@sincpro/client-framework";
import { type Criteria, fromRows, type Page, resource } from "@sincpro/criteria";
import { StaleAggregate } from "@sincpro/mobile/exceptions";
import {
  actionMenu,
  defineRecords,
  recordAction,
  recordPoint,
  recordView,
  RecordWorkspace,
  selectionKeys,
} from "@sincpro/mobile/records";

type Row = { id: number; name: string; version: number };
class Read extends Command<Row> {
  constructor(readonly id: number) {
    super();
  }
}
class Save extends Command<Row> {
  constructor(readonly row: Row) {
    super();
  }
}
class Search extends Command<Page<Row>> {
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
