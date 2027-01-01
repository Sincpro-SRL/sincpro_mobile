import assert from "node:assert/strict";
import test from "node:test";

import { BoundedContext, Command, Feature, Query } from "@sincpro/client-framework";
import { type Criteria, criteria, fromRows, type Page, resource } from "@sincpro/criteria";
import { defineRecords, RecordBatch, RecordSession } from "@sincpro/mobile/records";
class Entry {
  #title: string;
  constructor(
    readonly id: number,
    title: string,
    readonly version = 1,
  ) {
    this.#title = title;
  }
  title() {
    return this.#title;
  }
}
const rows = [new Entry(0, "Uno"), new Entry(2, "Dos"), new Entry(3, "Tres")];
class Get extends Query<Entry> {
  constructor(readonly id: number) {
    super();
  }
}
class Search extends Query<Page<Entry>> {
  constructor(readonly asked: Criteria<Entry>) {
    super();
  }
}
class Save extends Command<Entry> {
  constructor(
    readonly entry: Entry,
    readonly title: string,
  ) {
    super();
  }
}
type Draft = { title: string };
function setup(
  write: (command: Save) => Promise<Entry>,
  read: (id: number) => Promise<Entry> = async (id) => rows.find((row) => row.id === id)!,
) {
  const bus = new BoundedContext("entries");
  bus.feature(Get)(
    class Read extends Feature<Get, Entry> {
      async execute(c: Get) {
        return read(c.id);
      }
    },
  );
  bus.feature(Save)(
    class Write extends Feature<Save, Entry> {
      async execute(c: Save) {
        return write(c);
      }
    },
  );
  bus.feature(Search)(
    class List extends Feature<Search, Page<Entry>> {
      async execute(c: Search) {
        return resource(fromRows(rows, { identity: "id" })).page(c.asked);
      }
    },
  );
  const records = defineRecords<Entry, number, Draft>({
    bus,
    key: (row) => row.id,
    get: (id) => new Get(id),
    search: (asked) => new Search(asked),
    draft: (row) => ({ title: row.title() }),
    save: (row, draft) => new Save(row, draft.title),
    validate: (draft) =>
      draft.title.trim() ? [] : [{ id: "title", label: "Título", message: "Obligatorio" }],
  });
  return { records, session: new RecordSession(records, [0, 2, 3]) };
}
test("a late read cannot replace the newer record, including a zero id", async () => {
  const slow = Promise.withResolvers<Entry>();
  const { session } = setup(
    async (c) => c.entry,
    async (id) => (id === 0 ? slow.promise : rows[1]),
  );
  const old = session.open(0);
  await session.open(2);
  slow.resolve(rows[0]);
  await old;
  assert.equal(session.snapshot().record, rows[1]);
  assert.equal(session.snapshot().position, 2);
});
test("guard navigation, reject invalid data, serialize saving and use the confirmed version", async () => {
  const request = Promise.withResolvers<Entry>();
  const calls: Save[] = [];
  const { session } = setup(async (c) => {
    calls.push(c);
    return request.promise;
  });
  await session.open(0);
  session.change({ title: "" });
  assert.equal(await session.save(), false);
  assert.equal(session.snapshot().issues[0].id, "title");
  assert.equal(calls.length, 0);
  session.change({ title: "Editado" });
  await session.move(2);
  assert.equal(session.snapshot().pending?.kind, "move");
  session.cancel();
  assert.equal(session.snapshot().draft?.title, "Editado");
  const saving = session.save();
  assert.equal(await session.save(), false);
  await session.move(3);
  session.change({ title: "No" });
  const saved = new Entry(0, "Confirmado", 2);
  request.resolve(saved);
  assert.equal(await saving, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].entry, rows[0]);
  assert.equal(session.snapshot().record, saved);
  assert.equal(session.snapshot().draft?.title, "Confirmado");
  assert.equal(session.snapshot().dirty, false);
});
test("a refused or conflicting save keeps the edit and never changes position", async () => {
  class Conflict extends Error {
    static failureKind = "conflict";
  }
  const { session } = setup(async () => {
    throw new Conflict("stale");
  });
  await session.open(0);
  session.change({ title: "Local" });
  await session.move(2);
  assert.equal(await session.resolve("save"), false);
  assert.equal(session.snapshot().failure?.kind, "conflict");
  assert.equal(session.snapshot().draft?.title, "Local");
  assert.equal(session.snapshot().position, 1);
  await session.move(2);
  await session.resolve("discard");
  assert.equal(session.snapshot().record, rows[1]);
});
test("the listing scope is applied before paging, a batch keeps failures and retries only them", async () => {
  const { records } = setup(async (c) => c.entry);
  const reading = records
    .list({ selection: { field: "id", operator: ">", value: 0 } })
    .read(criteria<Entry>().order("id").limit(1));
  await reading.load();
  assert.equal(reading.rows[0], rows[1]);
  await reading.more();
  assert.deepEqual(reading.rows, [rows[1], rows[2]]);
  assert.equal(reading.snapshot().more, false);
  const batch = new RecordBatch<number>();
  const seen: number[] = [];
  await batch.run([0, 2, 2, 3], async (id) => {
    seen.push(id);
    if (id === 2) throw new Error("failed");
  });
  assert.deepEqual(batch.snapshot().remaining, [2]);
  await batch.retry(async (id) => {
    seen.push(id);
  });
  assert.deepEqual(seen, [0, 2, 3, 2]);
  assert.equal(batch.snapshot().remaining.length, 0);
});

test("field errors are addressable, and a corrected retry continues exactly once", async () => {
  const { ChecksFailed } = await import("@sincpro/mobile/exceptions");
  let tries = 0;
  const { records } = setup(async (command) => {
    if (!tries++)
      throw new ChecksFailed([{ rule: "name", message: "Ocupado", path: ["title"] }]);
    return new Entry(command.entry.id, command.title, 2);
  });
  let exits = 0;
  const session = new RecordSession(records, [0], () => exits++);
  await session.open(0);
  session.change({ title: "Primero" });
  await session.leave();
  assert.equal(await session.resolve("save"), false);
  assert.equal(exits, 0);
  assert.equal(session.snapshot().issues[0].message, "Ocupado");
  session.change({ title: "Segundo" });
  await session.leave();
  assert.equal(await session.resolve("save"), true);
  assert.equal(exits, 1);
  assert.equal(session.snapshot().status, "closed");
  assert.equal(await session.leave(), false);
});

test("an interrupted batch preserves skipped ids, reports progress and rejects concurrent runs", async () => {
  const batch = new RecordBatch<number>();
  const gate = Promise.withResolvers<void>();
  const running = batch.run([1, 2, 3], () => gate.promise);
  await assert.rejects(
    batch.run([4], async () => {}),
    /already running/,
  );
  batch.cancel();
  gate.resolve();
  const result = await running;
  assert.equal(result.done, 1);
  assert.equal(result.skipped, 2);
  assert.deepEqual(batch.snapshot().remaining, [2, 3]);
});

test("reload after a conflict retains work until the replacement actually arrives", async () => {
  class Stale extends Error {
    static failureKind = "conflict";
  }
  let reads = 0;
  const { session } = setup(
    async () => {
      throw new Stale();
    },
    async () => {
      if (++reads === 2) throw new Error("unavailable");
      return rows[0];
    },
  );
  await session.open(0);
  session.change({ title: "Pendiente" });
  await session.save();
  await session.reload();
  assert.equal(await session.resolve("discard"), false);
  assert.equal(session.snapshot().draft?.title, "Pendiente");
  assert.equal(session.snapshot().dirty, true);
  assert.equal(session.snapshot().status, "ready");
});

test("lookup sends a bounded Command, keeps disabled choices and uses original records", async () => {
  const { records } = setup(async (c) => c.entry);
  const lookup = records.lookup(
    (text) => criteria<Entry>().selection(["id", "=", Number(text)]),
    (row) => ({ label: row.title(), disabled: row.id === 0 }),
  );
  assert.deepEqual(await lookup("0"), [{ label: "Uno", value: 0, disabled: true }]);
  assert.deepEqual(await lookup("2"), [{ label: "Dos", value: 2, disabled: false }]);
});
test("an edit is independent of list reordering and selection is scoped to loaded rows", async () => {
  const { recordTrail, RecordSelection } = await import("@sincpro/mobile/records");
  const trail = recordTrail(rows, (row) => row.id);
  const selection = new RecordSelection<number>();
  selection.toggle(0);
  selection.toggle(3);
  selection.reconcile(trail.slice(1));
  assert.deepEqual(selection.snapshot().keys, [3]);
  selection.selectAll(trail);
  assert.deepEqual(selection.snapshot().keys, [0, 2, 3]);
  selection.clear();
  assert.deepEqual(selection.snapshot().keys, []);
  assert.throws(() => recordTrail([rows[0], rows[0]], (row) => row.id), /Duplicate/);
});

test("saving before navigation notifies the host of the confirmed record once before moving", async () => {
  const saved = new Entry(0, "Guardado", 2);
  const { session } = setup(async () => saved);
  await session.open(0);
  session.change({ title: "Cambio" });
  await session.move(2);
  const seen: Entry[] = [];
  assert.equal(await session.save(), false);
  assert.equal(await session.resolve("save", (record) => seen.push(record)), true);
  assert.deepEqual(seen, [saved]);
  assert.equal(session.snapshot().position, 2);
  assert.equal(session.snapshot().pending, undefined);
});

test("draft recovery skips clean editors and canceled scopes, projecting only allowed fields", async () => {
  const { session } = setup(async (c) => c.entry);
  const scope = new AbortController();
  await session.open(0);
  const forbidden = () => assert.fail("must not capture");
  assert.equal(await session.captureDraft(forbidden, scope.signal), undefined);
  session.change({ title: "draft" });
  const recovery = session.captureDraft(
    (row, draft) => ({ id: row.id, title: draft.title }),
    scope.signal,
  );
  session.change({ title: "newer" });
  assert.deepEqual(await recovery, { status: "draft", draft: { id: 0, title: "draft" } });
  scope.abort();
  assert.equal(await session.captureDraft(forbidden, scope.signal), undefined);
});

test("a recovery attached while the failure is mapped also sees the refusal", async () => {
  const scope = new AbortController();
  const { session, records } = setup(async () => {
    throw new Error("failure");
  });
  let recovered: Promise<unknown> | undefined;
  records.issuesOf = () => {
    recovered = session.captureDraft((_, draft) => draft.title, scope.signal);
    return [];
  };
  await session.open(0);
  session.change({ title: "pending" });
  assert.equal(await session.save(), false);
  assert.ok(recovered);
  assert.deepEqual(await Promise.race([recovered, Promise.resolve("still pending")]), {
    status: "failed",
    kind: "internal",
    draft: "pending",
  });
});

test("each recovery stays with its write when a listener immediately retries", async () => {
  const scope = new AbortController();
  const writes = [Promise.withResolvers<Entry>(), Promise.withResolvers<Entry>()];
  let attempt = 0;
  const { session } = setup(async () => writes[attempt++].promise);
  await session.open(0);
  session.change({ title: "edited" });
  let retry: Promise<boolean> | undefined;
  const off = session.subscribe(() => {
    if (session.snapshot().failure && !retry) retry = session.save();
  });
  const saving = session.save();
  const result = session.captureDraft((_, draft) => draft.title, scope.signal);
  writes[0].reject(new Error("temporary"));
  assert.equal(await saving, false);
  assert.ok(retry);
  const retried = session.captureDraft((_, draft) => draft.title, scope.signal);
  writes[1].resolve(new Entry(0, "edited", 2));
  assert.equal(await retry, true);
  assert.deepEqual(await result, { status: "failed", kind: "internal", draft: "edited" });
  assert.deepEqual(await retried, { status: "saved" });
  off();
});
