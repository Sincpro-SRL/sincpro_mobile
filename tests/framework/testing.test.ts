import assert from "node:assert/strict";
import test from "node:test";

import { BoundedContext, Command, servicesWith } from "@sincpro/client-framework";
import type { Notifier } from "@sincpro/mobile/domain/notifier";
import { DomainModule } from "@sincpro/mobile/framework/domain_module";
import {
  moduleIssues,
  recordingNotifier,
  testContext,
  testDelivery,
} from "@sincpro/mobile/testing";

interface Dependencies {
  notifier: Notifier;
  values: number[];
}
const { Feature } = servicesWith<Dependencies>();
class Add extends Command<number> {
  constructor(readonly amount: number) {
    super();
  }
}
class InvalidAmount extends Error {}
const original = new BoundedContext<Dependencies>("counter");
original.addDependency("values", []).addDependency("notifier", recordingNotifier());
original.expectErrors(InvalidAmount);
@original.feature(Add)
export class AddValue extends Feature<Add, number> {
  async execute({ amount }: Add) {
    if (amount < 0) throw new InvalidAmount();
    this.values.push(amount);
    this.notifier.notify({
      name: "added",
      title: "Listo",
      message: "Guardado",
      variant: "success",
    });
    return this.values.length;
  }
}

test("isolated scenarios execute real Features, observe refusals and never replace production dependencies", async () => {
  const notices = recordingNotifier();
  const first = testContext(original, { values: [], notifier: notices });
  const second = testContext(original, { values: [], notifier: recordingNotifier() });
  assert.deepEqual(
    await Promise.all([first.bus.execute(new Add(3)), second.bus.execute(new Add(4))]),
    [1, 1],
  );
  await assert.rejects(first.bus.execute(new Add(-1)), InvalidAmount);
  assert.deepEqual(first.bus.deps.values, [3]);
  assert.deepEqual(second.bus.deps.values, [4]);
  assert.deepEqual(original.deps.values, []);
  assert.equal(first.started.length, 2);
  assert.equal(first.completed[0].answer, 1);
  assert.equal(first.failed[0].outcome, "refused");
  assert.equal(notices.notices[0].name, "added");
  first.dispose();
  await first.bus.execute(new Add(0));
  assert.equal(first.started.length, 2);
});

class CounterModule extends DomainModule {
  key = "counter";
  name = "Counter";
  constructor(private readonly bus: typeof original) {
    super();
  }
  override boundedContexts() {
    return [this.bus];
  }
  override consumes() {
    return [Add];
  }
}
test("offline delivery uses the module's declared subscriber and drains once when ready", async () => {
  const { bus } = testContext(original, { values: [], notifier: recordingNotifier() });
  const delivery = testDelivery([new CounterModule(bus)], { online: false });
  await delivery.publisher.send(new Add(7));
  assert.equal(delivery.store.messages.length, 1);
  assert.deepEqual(bus.deps.values, []);
  await delivery.setOnline(true);
  await delivery.drain();
  assert.deepEqual(bus.deps.values, [7]);
  assert.equal(delivery.store.messages[0].state, "delivered");
  assert.deepEqual(original.deps.values, []);
});
test("composition checks report duplicate modules and Commands without a consumer before boot", () => {
  const good = new CounterModule(original);
  assert.deepEqual(moduleIssues([good]), []);
  class Missing extends CounterModule {
    override boundedContexts() {
      return [];
    }
  }
  const issues = moduleIssues([new Missing(original), new Missing(original)]);
  assert.ok(issues.some((issue) => issue.kind === "duplicate-module"));
  assert.ok(issues.some((issue) => issue.kind === "unhandled-command"));
});

test("a document store scenario rolls back across tables and returns detached values", async () => {
  const { MemoryDocumentDatabase } = await import("@sincpro/mobile/testing/sqlite");
  const db = new MemoryDocumentDatabase();
  const notes = db.store("notes", ["tag"]);
  const events = db.store("events");
  const row = { uuid: "A", version: 1, data: "{}", columns: { tag: "original" } };
  await notes.insert(row);
  const detached = await notes.read("A");
  detached!.columns.tag = "other";
  assert.equal((await notes.read("A"))?.columns.tag, "original");
  await assert.rejects(
    notes.transaction(async () => {
      await notes.remove("A");
      await events.insert({ ...row, columns: {} });
      throw new Error("rollback");
    }),
    /rollback/,
  );
  assert.ok(await notes.read("A"));
  assert.equal((await events.list()).length, 0);
  assert.equal(await notes.update({ ...row, version: 2 }, 0), false);
  assert.throws(() => db.store("invalid name"), /identifier/);
});

test("composition catches a second consumer and duplicate migrations without running them", () => {
  class SchemaModule extends CounterModule {
    override migrations() {
      return [
        {
          name: "v1",
          migrationFn: async () => {
            throw new Error("no native bootstrap");
          },
        },
      ];
    }
  }
  class Second extends SchemaModule {
    override key = "second";
  }
  const issues = moduleIssues([new SchemaModule(original), new Second(original.fresh())]);
  assert.deepEqual(
    issues.map((i) => i.kind),
    ["ambiguous-command", "duplicate-migration", "ambiguous-command"],
  );
});

test("testContext supplies a missing port and replaces a registered one without mutating either original", async (t) => {
  const counterBoundedContext = new BoundedContext<Dependencies>("without-bootstrap");
  counterBoundedContext.feature(Add)(AddValue);
  const values: number[] = [];
  counterBoundedContext.addDependency("values", values);
  const notifier = recordingNotifier();
  const scenario = testContext(counterBoundedContext, { values: [], notifier });
  t.after(() => scenario.dispose());
  assert.equal(await scenario.bus.execute(new Add(8)), 1);
  assert.deepEqual(scenario.bus.deps.values, [8]);
  assert.deepEqual(values, []);
  assert.equal(notifier.notices.length, 1);
  assert.throws(() => counterBoundedContext.deps.notifier, /not registered/);
});
