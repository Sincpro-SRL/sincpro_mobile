import assert from "node:assert/strict";
import test from "node:test";

import { criteria } from "@sincpro/criteria";
import { AggregateNotFound, ChecksFailed, StaleAggregate } from "@sincpro/mobile/exceptions";
import { RecordSession } from "@sincpro/mobile/records";
import { moduleIssues, recordingNotifier, testContext } from "@sincpro/mobile/testing";
import { MemoryDocumentDatabase } from "@sincpro/mobile/testing/sqlite";

import { Customer, RenameCustomer } from "./domain/customer";
import { customerChoices } from "./extensions";
import { CustomersModule } from "./module";
import { customerRecords } from "./records";
import { customersBoundedContext } from "./services";

async function setup(t: test.TestContext) {
  const customers = new MemoryDocumentDatabase().repository(Customer, "customers");
  const notifier = recordingNotifier();
  const scenario = testContext(customersBoundedContext, { customers, notifier });
  t.after(() => scenario.dispose());
  const [ana, beto] = ["Ana", "Beto"].map((name) => Customer.obj<Customer>({ name }));
  await customers.save([ana, beto]);
  const records = customerRecords(scenario.bus);
  const page = await records.list().page(criteria<Customer>().order("name").limit(10));
  assert.deepEqual(
    page.rows.map((row) => row.name),
    ["Ana", "Beto"],
  );
  const session = new RecordSession(records, page.rows.map(records.key));
  assert.equal(await session.open(ana.uuid), true);
  return { customers, notifier, scenario, session, ana, beto };
}

test("a list opens a customer, validates the draft and advances only after the write", async (t) => {
  const { session, notifier, customers, ana, beto } = await setup(t);
  session.change({ name: " " });
  assert.equal(await session.save(), false);
  assert.equal(session.snapshot().issues[0].id, "name");
  assert.equal(notifier.notices.length, 0);
  session.change({ name: " Andrea " });
  assert.equal(await session.move(2), false);
  assert.equal(await session.resolve("save"), true);
  assert.equal(session.snapshot().key, beto.uuid);
  const saved = await customers.get(ana.uuid);
  assert.equal(saved?.name, "Andrea");
  assert.equal(saved?.version, ana.version + 1);
  assert.equal(notifier.notices.length, 1);
});

test("a competing edit preserves the user's work and does not signal success", async (t) => {
  const { session, customers, ana, notifier } = await setup(t);
  const other = await customers.get(ana.uuid);
  assert.ok(other);
  other.name = "Actualización externa";
  await customers.save([other]);
  session.change({ name: "Edición local" });
  await session.move(2);
  assert.equal(await session.resolve("save"), false);
  assert.ok(session.snapshot().error instanceof StaleAggregate);
  assert.equal(session.snapshot().draft?.name, "Edición local");
  assert.equal(session.snapshot().failure?.kind, "conflict");
  assert.equal(session.snapshot().key, ana.uuid);
  assert.equal(notifier.notices.length, 0);
  await session.reload();
  assert.equal(await session.resolve("discard"), true);
  assert.equal(session.snapshot().draft?.name, "Actualización externa");
});

test("the use case enforces the rule even when the caller bypasses the form", async (t) => {
  const { scenario, ana, notifier } = await setup(t);
  await assert.rejects(
    scenario.bus.execute(new RenameCustomer(ana.uuid, ana.version, "  ")),
    ChecksFailed,
  );
  assert.equal(scenario.failed.at(-1)?.outcome, "refused");
  assert.equal(notifier.notices.length, 0);
});

test("two composed modules can host the same entity without sharing state", async () => {
  const first = new CustomersModule({
    customers: new MemoryDocumentDatabase().repository(Customer, "customers"),
    notifier: recordingNotifier(),
  });
  const second = new CustomersModule({
    customers: new MemoryDocumentDatabase().repository(Customer, "customers"),
    notifier: recordingNotifier(),
  });
  assert.deepEqual(moduleIssues([first]), []);
  const row = Customer.obj<Customer>({ name: "Ana" });
  await first.bus.deps.customers.save(row);
  assert.equal((await customerRecords(first.bus).read(row.uuid)).name, "Ana");
  await assert.rejects(customerRecords(second.bus).read(row.uuid), AggregateNotFound);
});

test("a project can supply a chooser without changing the list or leaking inactive records into a selection", async () => {
  const customers = new MemoryDocumentDatabase().repository(Customer, "customers");
  const module = new CustomersModule({ customers, notifier: recordingNotifier() });
  const ana = Customer.obj<Customer>({ name: "Ana", active: false });
  await customers.save([ana, Customer.obj<Customer>({ name: "Beto" })]);
  const lookup = customerChoices(module);
  assert.deepEqual(await lookup("ana"), [{ label: "Ana", value: ana.uuid, disabled: true }]);
});
