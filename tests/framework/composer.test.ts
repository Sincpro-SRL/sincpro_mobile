import assert from "node:assert/strict";
import test from "node:test";

import { changeFeed } from "@sincpro/client-framework";
import {
  createMobileComposer,
  createRuntime,
  defineScreen,
  defineState,
  type MobileModule,
  type ScreenVisit,
} from "@sincpro/mobile/composer";
import { StaleAggregate } from "@sincpro/mobile/exceptions";
import {
  type DraftRecovery,
  recordPoint,
  RecordSelection,
  recordsFromService,
  recordView,
  RecordWorkspace,
} from "@sincpro/mobile/records";
import { memoryRouter } from "@sincpro/mobile/testing";

const online = defineState("session.online", () => false);

test("state is shared by key inside one session, with independent subscriptions and no singleton", () => {
  const changes = changeFeed();
  const a = createRuntime({ changes }),
    b = createRuntime();
  assert.equal(a.changes, changes);
  const selection = defineState("orders.selected", () => new RecordSelection<number>());
  const sameName = defineState("session.online", () => "different module");
  a.get(selection).toggle(0);
  assert.deepEqual(a.get(selection).snapshot().keys, [0]);
  assert.deepEqual(b.get(selection).snapshot().keys, []);
  const events: boolean[] = [];
  const stop = a.subscribe(online, () => events.push(a.get(online)));
  a.set(online, true);
  a.set(online, true);
  a.set(sameName, "available");
  a.update(online, (value) => !value);
  stop();
  a.set(online, true);
  assert.deepEqual(events, [true, false]);
  assert.equal(b.get(online), false);
  assert.equal(a.get(sameName), "available");
});

test("closing a session releases hardware listeners once and refuses late writes", () => {
  const runtime = createRuntime();
  let closed = 0;
  runtime.signal.addEventListener("abort", () => closed++);
  runtime.dispose();
  runtime.dispose();
  assert.equal(closed, 1);
  assert.throws(() => runtime.set(online, true), /disposed/i);
  assert.throws(() => runtime.get(online), /disposed/i);
});

const invoice = defineScreen<{ id: number }>("sales.invoice", {
  decode(raw) {
    if (typeof raw !== "string" || !/^\d+$/.test(raw)) throw new Error("Invalid invoice");
    return { id: Number(raw) };
  },
});
const scan = defineScreen<{ mode: string }, string>("hardware.scan", {
  presentation: "fullscreen",
});
const actions = recordPoint<{ label: string }>("sales.actions");
const sales: MobileModule = {
  id: "sales",
  screens: [invoice.bind()],
  menu: [invoice.item({ id: "last", label: "Last", params: { id: 0 } })],
};
const hardware: MobileModule = {
  id: "hardware",
  enabled: (runtime) => runtime.get(online),
  screens: [scan.bind()],
  contributions: [actions.add({ id: "scan", label: "Scan" })],
  menu: [
    scan.item({ id: "read", label: "Scan", group: "tools", params: { mode: "barcode" } }),
  ],
};

function fixture() {
  const runtime = createRuntime(),
    router = memoryRouter();
  const composer = createMobileComposer({ runtime, router, modules: [sales, hardware] });
  return { composer, runtime, router };
}

test("one module list supplies typed menus, optional extensions and guarded screens", () => {
  const { composer, runtime, router } = fixture();
  assert.deepEqual(
    composer.menu().map((item) => item.label),
    ["Last"],
  );
  assert.deepEqual(composer.collect(actions), []);
  assert.throws(() => composer.open(scan, { mode: "code" }), /unavailable/i);
  assert.equal(router.visits.length, 0);
  runtime.set(online, true);
  assert.equal(composer.collect(actions)[0].label, "Scan");
  const visit = composer.menu("tools")[0].open();
  assert.equal(visit.presentation, "fullscreen");
  assert.equal(visit.props(scan).params.mode, "barcode");
  assert.throws(() => visit.props(invoice), /different/i);
  assert.equal(composer.find(visit.key), visit);
  runtime.set(online, false);
  assert.equal(visit.signal.aborted, true);
  assert.equal(composer.find(visit.key), undefined);
  assert.equal(router.visits.length, 0);
});

test("public entry accepts only opted-in links and rejects an impostor with the same id", () => {
  const { composer, runtime, router } = fixture();
  runtime.set(online, true);
  assert.throws(() => composer.openLink("hardware.scan", {}), /link/i);
  assert.throws(() => composer.openLink("sales.invoice", "wrong"), /Invalid invoice/);
  assert.throws(() => composer.openLink("unknown", "1"), /unknown/i);
  assert.throws(() => composer.open(defineScreen<number>(invoice.id), 2), /unknown/i);
  assert.equal(router.visits.length, 0);
  const visit = composer.openLink("sales.invoice", "0");
  assert.deepEqual(visit.props(invoice).params, { id: 0 });
  visit.cancel();
  assert.equal(router.visits.length, 0);
});

test("separate visits return only their own result and host back cancels the pending flow", async () => {
  const { composer, runtime, router } = fixture();
  runtime.set(online, true);
  const one = composer.pick(scan, { mode: "barcode" });
  const two = composer.pick(scan, { mode: "qr" });
  const [a, b] = router.visits;
  assert.notEqual(a.key, b.key);
  b.props(scan).finish("abc");
  b.props(scan).finish("twice");
  assert.equal(await two, "abc");
  assert.deepEqual(router.visits, [a]);
  router.back();
  assert.equal(await one, undefined);
  assert.equal(router.visits.length, 0);
});

test("session disposal cancels pending results and rejects late callbacks", async () => {
  const { composer, runtime, router } = fixture();
  runtime.set(online, true);
  const pending = composer.pick(scan, { mode: "qr" });
  const [visit] = router.visits;
  runtime.dispose();
  visit.props(scan).finish("late");
  assert.equal(await pending, undefined);
  assert.equal(router.visits.length, 0);
  assert.throws(() => composer.open(invoice, { id: 1 }), /disposed/i);
});

test("duplicate module, screen or menu registrations fail before navigation", () => {
  const { runtime, router } = fixture();
  const compose = (extra: MobileModule) =>
    createMobileComposer({ runtime, router, modules: [sales, extra] });
  assert.throws(() => compose(sales), /duplicate module/i);
  assert.throws(
    () => compose({ id: "copy", screens: [invoice.bind()] }),
    /duplicate screen/i,
  );
  assert.throws(() => compose({ id: "copy", menu: sales.menu }), /duplicate menu/i);
});

test("a host can implement its own route table and recover after a presentation error", async () => {
  const runtime = createRuntime();
  const opened: ScreenVisit[] = [];
  const router = {
    present(visit: ScreenVisit) {
      opened.push(visit);
      throw new Error("router failed");
    },
    dismiss() {
      assert.fail("never presented");
    },
  };
  const composer = createMobileComposer({ runtime, router, modules: [sales] });
  await assert.rejects(composer.pick(invoice, { id: 1 }), /router failed/);
  assert.equal(composer.find(opened[0].key), undefined);
  assert.equal(opened[0].signal.aborted, true);
});

test("feature changes recheck screen policy including cached menu events and direct links", async () => {
  const runtime = createRuntime(),
    router = memoryRouter();
  const device = defineScreen<number, string>("hardware.device", {
    allowed: (scope, id) => scope.get(online) && id === 1,
    decode: () => 1,
  });
  const composer = createMobileComposer({
    runtime,
    router,
    modules: [
      {
        id: "devices",
        screens: [device.bind()],
        menu: [device.item({ id: "printer", params: 1, label: "Printer" })],
      },
    ],
  });
  assert.throws(() => composer.openLink(device.id, null), /Unavailable/);
  runtime.set(online, true);
  const [item] = composer.menu();
  assert.throws(() => composer.open(device, 2), /Unavailable/);
  const result = composer.pick(device, 1);
  runtime.set(online, false);
  assert.equal(await result, undefined);
  assert.throws(() => item.open(), /Unavailable/);
});

test("picker abort is scoped to its caller, even when the same screen is opened twice", async () => {
  const { composer, runtime, router } = fixture();
  runtime.set(online, true);
  const controller = new AbortController();
  const pending = composer.pick(scan, { mode: "qr" }, { signal: controller.signal });
  const other = composer.open(scan, { mode: "qr" });
  controller.abort();
  assert.deepEqual(
    router.visits.map((v) => v.key),
    [other.key],
  );
  assert.equal(await pending, undefined);
  other.cancel();
  assert.equal(
    await composer.pick(scan, { mode: "qr" }, { signal: controller.signal }),
    undefined,
  );
  assert.equal(router.visits.length, 0);
});

test("a previously rendered screen can be loaded through its key and disappears on native back", () => {
  const { composer, router } = fixture();
  const visit = composer.open(invoice, { id: 1 });
  const other = fixture().composer;
  assert.equal(other.binding(visit), undefined);
  assert.equal(composer.binding(visit)?.screen, invoice);
  router.back();
  assert.equal(composer.binding(visit), undefined);
});

test("reactive registry projections stay stable between writes and update when a module is enabled", () => {
  const { runtime, composer } = fixture();
  const read = runtime.select(() => composer.collect(actions));
  const original = read();
  assert.equal(read(), original);
  runtime.set(online, true);
  assert.equal(read()[0].label, "Scan");
  assert.equal(read(), read());
  runtime.set(online, false);
  assert.deepEqual(read(), []);
  runtime.dispose();
  assert.throws(() => read(), /disposed/i);
});

test("a failed host dismissal cannot report picker success", async () => {
  const runtime = createRuntime();
  runtime.set(online, true);
  const router = memoryRouter();
  const composer = createMobileComposer({
    runtime,
    router: {
      ...router,
      dismiss() {
        throw new Error("Host failed");
      },
    },
    modules: [hardware],
  });
  const result = composer.pick(scan, { mode: "qr" });
  const [visit] = router.visits;
  const failure = assert.rejects(result, /Host failed/);
  visit.props(scan).finish("late");
  await failure;
  assert.equal(composer.find(visit.key), undefined);
});

test("session changes cannot apply a result from an old picker to another scope", async () => {
  const { runtime, composer, router } = fixture();
  runtime.set(online, true);
  const result = composer.pick(scan, { mode: "code" });
  const old = router.visits[0];
  runtime.dispose();
  const next = fixture();
  next.runtime.set(online, true);
  const current = next.composer.open(scan, { mode: "code" });
  old.props(scan).finish("old");
  assert.equal(await result, undefined);
  assert.equal(next.composer.find(old.key), undefined);
  assert.equal(next.composer.find(current.key), current);
  next.runtime.dispose();
});

test("links cannot invoke decoders of disabled modules", () => {
  const runtime = createRuntime();
  let decoded = 0;
  const disabled = defineScreen<string>("private.detail", {
    decode() {
      decoded++;
      return "private";
    },
  });
  const composer = createMobileComposer({
    runtime,
    router: memoryRouter(),
    modules: [{ id: "private", enabled: () => false, screens: [disabled.bind()] }],
  });
  assert.throws(() => composer.openLink(disabled.id, "anything"), /unavailable/i);
  assert.equal(decoded, 0);
});

test("an exception during the final policy check rejects the picker and removes the visit", async () => {
  const runtime = createRuntime(),
    router = memoryRouter();
  let fail = false;
  const view = defineScreen<void, string>("payments.check", {
    allowed() {
      if (fail) throw new Error("policy failed");
      return true;
    },
  });
  const composer = createMobileComposer({
    runtime,
    router,
    modules: [{ id: "sales", screens: [view.bind()] }],
  });
  const pending = composer.pick(view, undefined);
  fail = true;
  router.visits[0].props(view).finish("late");
  await assert.rejects(pending, /policy failed/);
  assert.equal(router.visits.length, 0);
});

for (const outcome of ["success", "failure", "abort"] as const) {
  test("synchronous picker waits for host acknowledgement: " + outcome, async () => {
    const runtime = createRuntime(),
      caller = new AbortController();
    let dismissals = 0;
    const composer = createMobileComposer({
      runtime,
      modules: [{ id: "device", screens: [scan.bind()] }],
      router: {
        present(visit) {
          if (outcome === "abort") caller.abort();
          visit.props(scan).finish("chosen");
          if (outcome === "failure") throw new Error("not mounted");
        },
        dismiss() {
          dismissals++;
        },
      },
    });
    const result = composer.pick(scan, { mode: "qr" }, { signal: caller.signal });
    if (outcome === "failure") await assert.rejects(result, /not mounted/);
    else assert.equal(await result, outcome === "success" ? "chosen" : undefined);
    assert.equal(dismissals, outcome === "failure" ? 0 : 1);
    runtime.dispose();
  });
}

test("a revoked screen can preserve a versioned draft without retaining access or its editor", async () => {
  const runtime = createRuntime(),
    router = memoryRouter();
  const row = { id: 0, version: 1, name: "Original" };
  const records = recordsFromService<typeof row, number, { name: string }>("sales.Customer", {
    key: (customer) => customer.id,
    draft: (customer) => ({ name: customer.name }),
    read: async () => row,
    search: async () => {
      throw new Error("unused");
    },
    write: async () => {
      throw new Error("no write allowed");
    },
  });
  const view = recordView("sales.Customer", records);
  const edit = defineScreen<number>("sales.edit");
  const drafts = defineState<{ id: number; version: number; name: string } | undefined>(
    "sales.draft",
    () => undefined,
  );
  const composer = createMobileComposer({
    runtime,
    router,
    modules: [{ id: "sales", enabled: (r) => r.get(online), screens: [edit.bind()] }],
  });
  runtime.set(online, true);
  const first = composer.open(edit, 0);
  const workspace = new RecordWorkspace(runtime.changes);
  const editor = await workspace.open(view, 0);
  const props = first.props(edit);
  props.signal.addEventListener("abort", () => workspace.dispose());
  props.onRevoke(() => {
    const state = editor.snapshot();
    assert.equal(props.signal.aborted, false);
    if (state.dirty && state.record && state.draft)
      runtime.set(drafts, {
        id: state.record.id,
        version: state.record.version,
        name: state.draft.name,
      });
  });
  editor.change({ name: "Draft" });
  runtime.set(online, false);
  assert.equal(workspace.reading(view, 0), undefined);
  assert.equal(composer.find(first.key), undefined);
  assert.throws(() => composer.open(edit, 0), /Unavailable/);
  runtime.set(online, true);
  const next = composer.open(edit, 0);
  const reopened = new RecordWorkspace(runtime.changes);
  const current = await reopened.open(view, next.props(edit).params);
  const backup = runtime.get(drafts)!;
  assert.equal(backup.id, 0);
  assert.equal(backup.version, current.snapshot().record!.version);
  current.change({ name: backup.name });
  assert.equal(current.snapshot().draft?.name, "Draft");
  assert.equal(row.name, "Original");
  reopened.dispose();
  runtime.dispose();
  assert.equal(createRuntime().get(drafts), undefined);
});

test("revocation cleanup skips explicit closes, unregistered callbacks and logout", () => {
  const { runtime, composer } = fixture();
  runtime.set(online, true);
  let saved = 0;
  const open = () => composer.open(scan, { mode: "qr" }).props(scan);
  const first = open();
  first.onRevoke(() => saved++);
  first.cancel();
  open().onRevoke(() => saved++)();
  runtime.set(online, false);
  runtime.set(online, true);
  open().onRevoke(() => saved++);
  runtime.dispose();
  assert.equal(saved, 0);
});

for (const stage of ["present", "dismiss"] as const) {
  test(
    "the host can withdraw access during " + stage + " before committing the result",
    async () => {
      const runtime = createRuntime();
      runtime.set(online, true);
      const composer = createMobileComposer({
        runtime,
        modules: [hardware],
        router: {
          present(visit) {
            visit.props(scan).finish("code");
            if (stage === "present") runtime.set(online, false);
          },
          dismiss() {
            if (stage === "dismiss") runtime.set(online, false);
          },
        },
      });
      assert.equal(await composer.pick(scan, { mode: "qr" }), undefined);
    },
  );
}
test("native removal during presentation cancels a staged picker without a duplicate dismissal", async () => {
  const runtime = createRuntime();
  runtime.set(online, true);
  const composer = createMobileComposer({
    runtime,
    modules: [hardware],
    router: {
      present(visit) {
        visit.props(scan).finish("staged");
        visit.removed();
      },
      dismiss() {
        assert.fail("native route already gone");
      },
    },
  });
  assert.equal(await composer.pick(scan, { mode: "qr" }), undefined);
});
test("native acknowledgement of our own dismissal preserves the selection", async () => {
  const runtime = createRuntime();
  runtime.set(online, true);
  const composer = createMobileComposer({
    runtime,
    modules: [hardware],
    router: {
      present(visit) {
        visit.props(scan).finish("chosen");
      },
      dismiss(visit) {
        visit.removed();
      },
    },
  });
  assert.equal(await composer.pick(scan, { mode: "qr" }), "chosen");
});
for (const outcome of ["saved", "failed", "logout"] as const) {
  test("recovery after revocation waits for the original write: " + outcome, async () => {
    const runtime = createRuntime(),
      router = memoryRouter();
    const edit = defineScreen<number>("customers.edit");
    const composer = createMobileComposer({
      runtime,
      router,
      modules: [{ id: "customers", enabled: (r) => r.get(online), screens: [edit.bind()] }],
    });
    const initial = { id: 0, name: "Original", version: 1, privateNote: "not for recovery" };
    let current = initial,
      reads = 0,
      writes = 0;
    const pending = Promise.withResolvers<typeof initial>();
    const view = recordView(
      "people.Customer",
      recordsFromService<typeof initial, number, { name: string }>("people.Customer", {
        key: (row) => row.id,
        draft: (row) => ({ name: row.name }),
        read: async () => {
          reads++;
          return current;
        },
        search: async () => {
          throw new Error("unused");
        },
        write: async () => {
          writes++;
          current = await pending.promise;
          return current;
        },
      }),
    );
    const backup = defineState<
      DraftRecovery<{ id: number; version: number; name: string }> | undefined
    >("customer.draft", () => undefined);
    runtime.set(online, true);
    const visit = composer.open(edit, 0);
    const workspace = new RecordWorkspace(runtime.changes);
    const session = await workspace.open(view, 0);
    visit.signal.addEventListener("abort", () => workspace.dispose());
    visit.props(edit).onRevoke(() =>
      runtime.set(
        backup,
        session.captureDraft(
          (row, draft) => ({ id: row.id, version: row.version, name: draft.name }),
          runtime.signal,
        ),
      ),
    );
    session.change({ name: "Edited" });
    const write = session.save();
    runtime.set(online, false);
    const recovery = runtime.get(backup)!;
    assert.equal(workspace.reading(view, 0), undefined);
    runtime.set(online, true);
    const reopened = composer.open(edit, 0);
    const next = new RecordWorkspace(runtime.changes);
    const resume = recovery.then(async (result) => {
      if (!result || reopened.signal.aborted) return undefined;
      const editor = await next.open(view, 0);
      return { result, row: editor.snapshot().record };
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 1);
    if (outcome === "logout") {
      runtime.dispose();
      assert.equal(await resume, undefined);
    }
    if (outcome === "failed") pending.reject(new StaleAggregate("changed"));
    else pending.resolve({ ...initial, name: "Edited", version: 2 });
    assert.equal(await write, outcome !== "failed");
    const restored = await resume;
    if (outcome === "failed") {
      assert.deepEqual(restored?.result, {
        status: "failed",
        kind: "conflict",
        draft: { id: 0, version: 1, name: "Edited" },
      });
    } else if (outcome === "saved") {
      assert.deepEqual(restored?.result, { status: "saved" });
      assert.equal(restored?.row?.version, 2);
    } else assert.equal(reads, 1);
    assert.equal(writes, 1);
    next.dispose();
    runtime.dispose();
  });
}
