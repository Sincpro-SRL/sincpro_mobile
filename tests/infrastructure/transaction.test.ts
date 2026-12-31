import assert from "node:assert/strict";
import test from "node:test";

import { sql } from "@sincpro/mobile/domain/database";
import {
  DBCursor,
  type SqliteTransaction,
  sqliteTransaction,
} from "@sincpro/mobile/infrastructure/database";

test("a concurrent sale survives the rollback of an unrelated closing", async () => {
  await DBCursor.execAsync("CREATE TABLE entries(name TEXT PRIMARY KEY)");
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const closing = sqliteTransaction(async (tx) => {
    tx.run(sql`INSERT INTO entries VALUES (${"closing"})`);
    started.resolve();
    await resume.promise;
    throw Error("printer disconnected");
  });
  await started.promise;
  assert.throws(() => DBCursor.getFirstSync("SELECT name FROM entries"), /active SQLite/);
  const sale = DBCursor.mutateDatabase("INSERT INTO entries VALUES (?)", "sale");
  const read = DBCursor.getAllAsync<{ name: string }>("SELECT name FROM entries");
  resume.resolve();
  await assert.rejects(closing, /printer/);
  await sale;
  assert.deepEqual(
    (await read).map((row) => row.name),
    ["sale"],
  );
});

test("failed deferred constraints roll back every table and release the connection", async () => {
  await DBCursor.execAsync(`CREATE TABLE shifts(id INTEGER PRIMARY KEY);
 CREATE TABLE payments(id INTEGER PRIMARY KEY, shift INTEGER REFERENCES shifts(id) DEFERRABLE INITIALLY DEFERRED);
 CREATE TABLE pending(id INTEGER PRIMARY KEY)`);
  const save = (tx: SqliteTransaction) => {
    tx.run(sql`INSERT INTO payments VALUES (1, 3)`);
    tx.run(sql`INSERT INTO pending VALUES (1)`);
  };
  let expired: SqliteTransaction | undefined;
  await assert.rejects(
    sqliteTransaction((tx) => {
      expired = tx;
      save(tx);
    }),
    /FOREIGN KEY/,
  );
  assert.throws(() => expired!.run(sql`DELETE FROM payments`), /Expired/);
  const outcome = await sqliteTransaction((tx) => {
    assert.deepEqual(tx.all(sql`SELECT * FROM pending`), []);
    assert.throws(() => tx.run(sql`BEGIN`), /query or mutation/);
    save(tx);
    tx.run(sql`INSERT INTO shifts VALUES (3)`);
    return tx.first<{ id: number }>(sql`SELECT id FROM payments`)!.id;
  });
  assert.equal(outcome, 1);
  assert.equal((await DBCursor.getAllAsync("SELECT * FROM pending")).length, 1);
});

test("two closings allocate distinct numbers and a leaked handle cannot write again", async () => {
  await DBCursor.execAsync("CREATE TABLE series(number INTEGER PRIMARY KEY)");
  const allocate = () =>
    sqliteTransaction(async (tx) => {
      const next = tx.first<{ n: number }>(
        sql`SELECT coalesce(max(number),0)+1 AS n FROM series`,
      )!.n;
      await Promise.resolve();
      tx.run(sql`INSERT INTO series VALUES (${next})`);
      return { next, tx };
    });
  const [a, b] = await Promise.all([allocate(), allocate()]);
  assert.deepEqual([a.next, b.next], [1, 2]);
  assert.throws(() => a.tx.all(sql`SELECT * FROM series`), /Expired/);
});

test("a failed closing restores aggregate versions and records and retries as one unit", async () => {
  const { DomainEvent, changeFeed } = await import("@sincpro/client-framework");
  const { Entity } = await import("@sincpro/mobile/domain/entity/entity");
  const { StoreMode } = await import("@sincpro/mobile/domain/repositories");
  const { sqliteDocuments, sqliteUnitOfWork } = await import("@sincpro/mobile/documents");
  const { default: migrations } = await import("@sincpro/mobile/entrypoints/db/migrations");
  await migrations.find((item) => item.name === "stored_events")!.migrationFn();
  class Paid extends DomainEvent {
    static readonly eventName = "sales.sale.v1.paid";
  }
  class Sale extends Entity {
    static make() {
      return Sale.obj<Sale>({});
    }
    closing = "";
  }
  class Closing extends Entity {
    static make() {
      return Closing.obj<Closing>({});
    }
  }
  const feed = changeFeed();
  const sales = sqliteDocuments(Sale, "cash_sales", {
    mode: StoreMode.RELAY,
    changes: { model: Sale.name, feed },
  });
  const closings = sqliteDocuments(Closing, "closings", {
    changes: { model: Closing.name, feed },
  });

  const sale = Sale.make(),
    closing = Closing.make();
  await sales.save(sale);
  const published: unknown[] = [];
  feed.follow((change) => published.push(change.keys));
  sale.closing = closing.uuid;
  const id = sale.record(Paid);
  const close = (fail: boolean) =>
    sqliteUnitOfWork(async (unit) => {
      await unit.repository(Closing).save(closing);
      await unit.repository(Sale).save(sale, { deliver: false });
      assert.equal((await unit.repository(Sale).get(sale.uuid))?.closing, closing.uuid);
      assert.equal(
        unit.sql.first<{ n: number }>(
          sql`SELECT COUNT(*) AS n FROM stored_events WHERE id=${id}`,
        )?.n,
        1,
      );
      assert.deepEqual(published, []);
      if (fail) throw Error("rollback closing");
    });
  await assert.rejects(close(true), /rollback closing/);
  assert.equal(sale.version, 1);
  assert.equal(closing.version, 0);
  assert.equal(sale.recordedEvents()[0]?.id, id);
  assert.equal(await closings.get(closing.uuid), null);
  assert.equal((await sales.get(sale.uuid))?.closing, "");
  assert.equal((await DBCursor.getAllAsync("SELECT * FROM stored_events")).length, 0);
  await close(false);
  assert.deepEqual(published, [{ Sale: [sale.uuid], Closing: [closing.uuid] }]);
  assert.equal(sale.version, 2);
  assert.equal(closing.version, 1);
  assert.equal(sale.recordedEvents().length, 0);
  assert.equal((await sales.get(sale.uuid))?.closing, closing.uuid);
  assert.equal((await DBCursor.getAllAsync("SELECT * FROM stored_events")).length, 1);
});

test("catching a stale write inside a unit cannot commit the earlier writes", async () => {
  const { Entity } = await import("@sincpro/mobile/domain/entity/entity");
  const { sqliteDocuments, sqliteUnitOfWork } = await import("@sincpro/mobile/documents");
  class Product extends Entity {
    static make() {
      return Product.obj<Product>({});
    }
  }
  const products = sqliteDocuments(Product, "unit_products");
  const previous = Product.make();
  await products.save(previous);
  const stale = (await products.get(previous.uuid))!;
  await products.save(previous);
  const next = Product.make();
  await assert.rejects(
    sqliteUnitOfWork(async (unit) => {
      await unit.repository(Product).save(next);
      await assert.rejects(unit.repository(Product).save(stale), /version/);
    }),
    /Incomplete repository write/,
  );
  assert.equal(next.version, 0);
  assert.equal(await products.get(next.uuid), null);
});

test("acknowledgement is restored on outer rollback", async () => {
  const { RemoteEntity } = await import("@sincpro/mobile/domain/entity/entity");
  const { sqliteDocuments, sqliteUnitOfWork } = await import("@sincpro/mobile/documents");
  class Invoice extends RemoteEntity {
    static make() {
      return Invoice.obj<Invoice>({});
    }
  }
  const invoices = sqliteDocuments(Invoice, "unit_invoices");
  const invoice = Invoice.make();
  await invoices.save(invoice);
  await assert.rejects(
    sqliteUnitOfWork(async (unit) => {
      await unit.repository(Invoice).acknowledge(invoice, 7);
      assert.equal(invoice.isDirty, false);
      throw Error("lost cursor");
    }),
    /lost cursor/,
  );
  assert.equal(invoice.isDirty, true);
  assert.equal(invoice.remoteId, undefined);
  assert.equal((await invoices.get(invoice.uuid))?.isDirty, true);
});
