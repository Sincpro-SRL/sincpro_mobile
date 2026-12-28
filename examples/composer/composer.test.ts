import assert from "node:assert/strict";
import test from "node:test";

import {
  createMobileComposer,
  createRuntime,
  defineScreen,
  defineState,
} from "@sincpro/mobile/composer";
import { RecordSession, recordsFromService } from "@sincpro/mobile/records";
import { memoryRouter } from "@sincpro/mobile/testing";

import {
  billing,
  choosePrinter,
  devices,
  payment,
  paymentActions,
  printer,
  printerChoice,
  printing,
  receiptTools,
} from "./modules";
import { keepCustomerDraft, reopen } from "./recovery";
import { routeAdapter } from "./routes";

test("one app opens a payment without hardware, another selects a device without affecting the first", async () => {
  const runtime = createRuntime();
  const basic = createMobileComposer({
    modules: [billing()],
    runtime,
    router: memoryRouter(),
  });
  const visit = basic.openLink(payment.id, "receipt-43");
  assert.equal(visit.props(payment).params.id, "receipt-43");
  assert.equal(basic.collect(receiptTools).length, 0);
  const router = memoryRouter();
  const withDevices = createMobileComposer({
    modules: [billing(), devices()],
    runtime: createRuntime(),
    router,
  });
  withDevices.runtime.set(printing, true);
  const result = withDevices.collect(receiptTools)[0].run(withDevices);
  router.visits[0].props(printer).finish("truck");
  await result;
  assert.equal(withDevices.runtime.get(printerChoice), "truck");
  assert.equal(runtime.get(printerChoice), undefined);
  const canceled = choosePrinter(withDevices);
  withDevices.runtime.set(printing, false);
  await canceled;
  assert.equal(withDevices.runtime.get(printerChoice), "truck");
  assert.equal(router.visits.length, 0);
  runtime.dispose();
  withDevices.runtime.dispose();
});
test("the file route receives just an opaque key and native back does not issue a second pop", () => {
  const keys: string[] = [];
  const composer = createMobileComposer({
    runtime: createRuntime(),
    modules: [billing()],
    router: routeAdapter({
      push: (route) => keys.push(route.params.visit),
      close: (key) => {
        const index = keys.indexOf(key);
        assert.notEqual(index, -1);
        keys.splice(index, 1);
      },
    }),
  });
  const a = composer.open(payment, { id: "43" });
  const b = composer.open(payment, { id: "44" });
  assert.deepEqual(keys, [a.key, b.key]);
  assert.equal(composer.find(keys[1])?.props(payment).params.id, "44");
  composer.find(keys.pop()!)!.removed();
  assert.equal(composer.find(b.key), undefined);
  a.cancel();
  assert.deepEqual(keys, []);
});

for (const close of ["visit", "account", "after read", "failed read"] as const) {
  test(`reopening a draft releases the reader on ${close}`, async () => {
    const runtime = createRuntime();
    const screen = defineScreen<{ id: string }>("customer");
    const composer = createMobileComposer({
      runtime,
      router: memoryRouter(),
      modules: [{ id: "customers", screens: [screen.bind()] }],
    });
    const visit = composer.open(screen, { id: "1" });
    const row = { id: "1", version: 1, name: "Ada" };
    const started = Promise.withResolvers<AbortSignal>();
    const read = Promise.withResolvers<typeof row>();
    const records = recordsFromService<typeof row, string, { name: string }>("customer", {
      key: (r) => r.id,
      draft: (r) => ({ name: r.name }),
      read: async (_id, signal) => {
        started.resolve(signal!);
        return read.promise;
      },
      write: async () => {
        throw new Error("unexpected write");
      },
      search: async () => {
        throw new Error("unexpected search");
      },
    });
    const session = new RecordSession(records, ["1"]);
    const result = reopen(runtime, visit.props(screen), session);
    const signal = await started.promise;
    if (close === "after read" || close === "failed read") {
      if (close === "failed read") read.reject(new Error("offline"));
      else read.resolve(row);
      assert.equal((await result)?.current, close === "after read" ? row : undefined);
      visit.cancel();
      runtime.dispose();
      assert.equal(session.snapshot().status, close === "after read" ? "ready" : "failed");
    } else {
      if (close === "visit") visit.cancel();
      else runtime.dispose();
      assert.equal(signal.aborted, true);
      read.resolve(row);
      assert.equal(await result, undefined);
      assert.equal(session.snapshot().status, "closed");
      assert.equal(session.snapshot().record, undefined);
      runtime.dispose();
    }
  });
}

test("payment actions survive visits to the same payment and stay isolated by account and payment", () => {
  const account = createRuntime();
  const other = createRuntime();
  const scope = paymentActions(account, "43");
  assert.equal(scope, paymentActions(account, "43"));
  assert.notEqual(scope, paymentActions(account, "44"));
  assert.notEqual(scope, paymentActions(other, "43"));
  account.dispose();
  assert.throws(() => paymentActions(account, "43"), /disposed/i);
  other.dispose();
});

test("clearing a handled recovery cannot delete a later customer draft", async () => {
  const runtime = createRuntime();
  const allowed = defineState("customer.enabled", () => true);
  const screen = defineScreen<{ id: string }>("customer", {
    allowed: (current) => current.get(allowed),
  });
  const composer = createMobileComposer({
    runtime,
    router: memoryRouter(),
    modules: [{ id: "customers", screens: [screen.bind()] }],
  });
  const row = { id: "1", version: 1, name: "Ada" };
  const records = recordsFromService<typeof row, string, { name: string }>("customer", {
    key: (customer) => customer.id,
    draft: (customer) => ({ name: customer.name }),
    read: async () => row,
    write: async () => {
      throw new Error("unexpected write");
    },
    search: async () => {
      throw new Error("unexpected search");
    },
  });
  async function open() {
    runtime.set(allowed, true);
    const props = composer.open(screen, { id: "1" }).props(screen);
    const session = new RecordSession(records, ["1"]);
    const recovery = await reopen(runtime, props, session);
    keepCustomerDraft(runtime, props, session);
    return { session, recovery };
  }
  const first = await open();
  first.session.change({ name: "First" });
  runtime.set(allowed, false);
  const second = await open();
  second.session.change({ name: "Second" });
  runtime.set(allowed, false);
  second.recovery!.clearRecovery();
  const latest = await open();
  assert.deepEqual(latest.recovery?.outcome, {
    status: "draft",
    draft: { ...row, name: "Second" },
  });
  latest.recovery!.clearRecovery();
  assert.equal((await open()).recovery?.outcome, undefined);
  runtime.dispose();
  latest.recovery!.clearRecovery();
});
