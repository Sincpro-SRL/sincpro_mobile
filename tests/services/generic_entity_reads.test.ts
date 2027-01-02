import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
  BoundedContext,
  Command,
  configureProcess,
  failureOf,
  Feature,
} from "@sincpro/client-framework";
import {
  memoryLogger,
  type MemoryTracer,
  memoryTracer,
} from "@sincpro/client-framework/testing";
import { criteria, measure, resource, selection } from "@sincpro/criteria";

import { sqliteDocuments } from "../../sincpro_mobile/adapters/repositories/document.repository.ts";
import { Entity } from "../../sincpro_mobile/domain/entity/entity.ts";
import { AggregateNotFound } from "../../sincpro_mobile/exceptions.ts";
import { DBCursor } from "../../sincpro_mobile/infrastructure/database/index.ts";
import {
  CommandFindEntities,
  CommandGetEntity,
  CommandGetManyEntities,
  CommandGroupEntities,
  CommandSearchEntities,
  commonBoundedContext,
} from "../../sincpro_mobile/services/index.ts";

/** An app's entity, as written: nothing declared for its reads. */
class Customer extends Entity {
  static make(data?: Partial<Customer>): Customer {
    return Customer.obj<Customer>(data);
  }

  vat = "";
}

const customers = sqliteDocuments(Customer, "generic_customers");

let tracer: MemoryTracer;

beforeEach(async () => {
  tracer = memoryTracer();
  configureProcess({ tracer, logger: { engine: memoryLogger() } });
  await customers.count();
  await DBCursor.mutateDatabase("DELETE FROM generic_customers");
});

async function saved(names: string[]): Promise<Customer[]> {
  const made = names.map((name, index) => Customer.make({ name, vat: `V-${index}` }));
  await customers.save(made);
  return made;
}

test("any entity is read with no use case declared: a page, newest first, typed", async () => {
  const made = await saved(["Ana", "Beto", "Carla"]);

  const page = await commonBoundedContext.execute(
    new CommandSearchEntities(Customer, { pagination: { limit: 2 } }),
  );
  const vat: string = page.rows[0].vat;

  assert.deepEqual(
    page.rows.map((customer) => customer.uuid),
    [...made]
      .map((customer) => customer.uuid)
      .sort()
      .reverse()
      .slice(0, 2),
  );
  assert.ok(vat.startsWith("V-"));
  assert.deepEqual(page.count, { value: 3, exact: true });
  const span = tracer.spans.find((one) => one.name === "common/SearchEntities");
  assert.equal(span?.attributes["reads.entity"], "Customer");
});

test("Get, GetMany and a select's text read any entity the same way", async () => {
  const [ana, beto] = await saved(["Ana López", "Beto", "Analía"]);

  const one = await commonBoundedContext.execute(new CommandGetEntity(Customer, ana.uuid));
  const several = await commonBoundedContext.execute(
    new CommandGetManyEntities(Customer, [beto.uuid, "gone", ana.uuid]),
  );
  const options = await commonBoundedContext.execute(
    new CommandFindEntities(Customer, "ANA"),
  );
  const missing = await commonBoundedContext
    .execute(new CommandGetEntity(Customer, "gone"))
    .catch((caught: unknown) => caught);

  assert.equal(one.name, "Ana López");
  assert.deepEqual(
    several.records.map((customer) => customer.name),
    ["Beto", "Ana López"],
  );
  assert.deepEqual(several.missing, ["gone"]);
  assert.deepEqual(options.rows.map((customer) => customer.name).sort(), [
    "Ana López",
    "Analía",
  ]);
  assert.ok(missing instanceof AggregateNotFound);
  assert.equal(failureOf(missing).kind, "not_found");
});

test("a screen's Reading walks the generic Search like any source", async () => {
  await saved(Array.from({ length: 7 }, (_, index) => `C-${index}`));
  const source = resource<Customer>((criteria) =>
    commonBoundedContext.execute(new CommandSearchEntities(Customer, criteria)),
  );

  const reading = source.read({ order: [{ field: "name" }], pagination: { limit: 3 } });
  await reading.load();
  while (reading.hasMore) await reading.more();

  assert.deepEqual(
    reading.rows.map((customer) => customer.name),
    ["C-0", "C-1", "C-2", "C-3", "C-4", "C-5", "C-6"],
  );
});

test("the reads take the criteria builder: typed fields, AND/OR written as they read", async () => {
  await saved(["Ana", "Beto", "Carla", "Dora"]);

  const page = await commonBoundedContext.execute(
    new CommandSearchEntities(
      Customer,
      criteria<Customer>()
        .selection(selection.any(["name", "like", "an"], ["vat", "=", "V-3"]))
        .order("name")
        .limit(5),
    ),
  );

  assert.deepEqual(
    page.rows.map((customer) => customer.name),
    ["Ana", "Dora"],
  );
});

/** A sale of the phone, with the day it was made in. */
class Sale extends Entity {
  region = "";
  product = "";
  amount = 0;
  soldOn = new Date(2026, 0, 5);
}
const sales = sqliteDocuments(Sale, "generic_sales");

test("any entity is grouped over every record that matches, and each group opens its own", async () => {
  await sales.save(
    [
      ["North", "Bread", 100],
      ["North", "Milk", 50],
      ["South", "Bread", 300],
      ["South", "Bread", 5],
    ].map(([region, product, amount]) =>
      Sale.obj<Sale>({ region, product, amount } as object),
    ),
  );

  const sold = await commonBoundedContext.execute(
    new CommandGroupEntities(
      Sale,
      criteria<Sale>()
        .selection(["amount", ">", 10])
        .groupBy("region", "product")
        .measures({ Sold: measure.sum("amount"), Dearest: measure.max("amount") })
        .orderGroups("-Sold"),
    ),
  );

  assert.deepEqual(
    sold.rows.map(({ value, count, measures }) => [value, count, measures]),
    [
      ["South", 1, { Sold: 300, Dearest: 300 }],
      ["North", 2, { Sold: 150, Dearest: 100 }],
    ],
  );
  const [, north] = sold.rows;
  assert.deepEqual(
    north.groups?.map(({ value }) => value),
    ["Bread", "Milk"],
  );
  // What was asked is in the criteria that opens a group: the one of 5 is in none.
  const [bread] = sold.rows[0].groups ?? [];
  const opened = await commonBoundedContext.execute(
    new CommandSearchEntities(Sale, bread.criteria),
  );
  assert.deepEqual(
    opened.rows.map(({ region, amount }) => [region, amount]),
    [["South", 300]],
  );
  const span = tracer.spans.find((one) => one.name === "common/GroupEntities");
  assert.equal(span?.attributes["reads.rows"], 3);
});

test("localRecords shares its scope across SQLite pages, lookup, and direct reads, writing through the project's bus", async () => {
  const { localRecords } = await import("@sincpro/mobile/entrypoints/ui/local_records");
  const { RecordSession } = await import("@sincpro/mobile/records");
  const [ana, other] = await saved(["Ana", "Ana externa"]);
  class Rename extends Command<Customer> {
    constructor(
      readonly original: Customer,
      readonly next: string,
    ) {
      super();
    }
  }
  const writeBus = new BoundedContext("customers");
  writeBus.feature(Rename)(
    class RenameCustomer extends Feature<Rename, Customer> {
      async execute(command: Rename) {
        const current = await customers.get(command.original.uuid);
        assert.ok(current);
        assert.equal(current.version, command.original.version);
        current.name = command.next;
        await customers.save([current]);
        return current;
      }
    },
  );
  const records = localRecords(Customer, {
    bus: writeBus,
    key: (row) => row.uuid,
    scope: criteria<Customer>().selection(["vat", "=", "V-0"]),
    draft: (row) => ({ name: row.name ?? "" }),
    save: (row, draft) => new Rename(row, draft.name),
  });
  const page = await records.list().page();
  assert.deepEqual(
    page.rows.map((item) => item.uuid),
    [ana.uuid],
  );
  assert.deepEqual(
    (await records.find("ana")).map((item) => item.uuid),
    [ana.uuid],
  );
  await assert.rejects(records.read(other.uuid), AggregateNotFound);
  const session = new RecordSession(records, [ana.uuid]);
  await session.open(ana.uuid);
  session.change({ name: "Andrea" });
  assert.equal(await session.save(), true);
  assert.equal((await customers.get(ana.uuid))?.name, "Andrea");
  assert.ok(
    tracer.spans.some((s) => s.name === "customers/RenameCustomer"),
    tracer.spans.map((s) => s.name).join(", "),
  );
});
