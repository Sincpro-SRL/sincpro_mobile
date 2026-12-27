import assert from "node:assert/strict";
import test from "node:test";

import { createMobileComposer, createRuntime } from "@sincpro/mobile/composer";
import { memoryRouter } from "@sincpro/mobile/testing";

import {
  billing,
  choosePrinter,
  devices,
  payment,
  printer,
  printerChoice,
  printing,
  receiptTools,
} from "./modules";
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
