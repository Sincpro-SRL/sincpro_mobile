import assert from "node:assert/strict";
import test from "node:test";

import { BoundedContext, Command, servicesWith } from "@sincpro/client-framework";
import { sql } from "@sincpro/mobile/domain/database";
import { DBCursor } from "@sincpro/mobile/infrastructure/database";
import {
  authorizedUnit,
  OfflineAccessDenied,
  OfflineSession,
  PageResult,
  prepareReplica,
  Replica,
} from "@sincpro/mobile/offline";

enum Permission {
  SELL = "sell",
  SYNC = "sync",
}
const owner = { company: "shop", register: "front", user: "ana" };
const other = { ...owner, company: "other" };
test("offline permissions guard direct bus calls, queued identities and expired grants", async () => {
  let time = 1;
  const session = new OfflineSession<Permission>(
    async (identity) => ({ ...identity, permissions: [Permission.SELL], expiresAt: 5 }),
    () => time,
  );
  class Sell extends Command<string> {}
  const salesBoundedContext = new BoundedContext("sales").expectErrors(OfflineAccessDenied);
  const { Feature } = servicesWith<Record<never, never>>();
  salesBoundedContext.feature(Sell)(
    class Sale extends Feature<Sell, string> {
      async execute() {
        return session.require(Permission.SELL, owner).owner.user;
      }
    },
  );
  const sell = () => salesBoundedContext.execute(new Sell());
  await assert.rejects(sell(), OfflineAccessDenied);
  await session.unlock(owner);
  assert.equal(await sell(), "ana");
  assert.throws(() => session.require(Permission.SYNC, owner), OfflineAccessDenied);
  const previous = session.require(Permission.SELL, owner);
  await session.unlock(other);
  assert.throws(previous.check, OfflineAccessDenied);
  await assert.rejects(sell(), OfflineAccessDenied);
  await session.unlock(owner);
  time = 5;
  await assert.rejects(sell(), OfflineAccessDenied);
});

test("replay and interrupted pages preserve movement totals, account isolation and conflicts", async () => {
  await prepareReplica();
  await DBCursor.execAsync("CREATE TABLE stock(q INTEGER); INSERT INTO stock VALUES(10)");
  const session = new OfflineSession<Permission>(async (identity) => ({
    ...identity,
    permissions: [Permission.SYNC],
  }));
  await session.unlock(owner);
  const access = session.require(Permission.SYNC, owner);
  const replica = new Replica(access, "stock");
  const page = {
    after: null,
    cursor: "a",
    entries: [
      { id: "tablet", value: 3 },
      { id: "phone", value: 4 },
    ],
  };
  const total = async () =>
    (await DBCursor.getFirstAsync<{ q: number }>("SELECT q FROM stock"))!.q;
  await assert.rejects(
    replica.apply(page, async ({ sql: tx }, q) => {
      tx.run(sql`UPDATE stock SET q=q-${q}`);
      if (q === 4) throw Error("interrupted");
    }),
    /interrupted/,
  );
  assert.equal(await total(), 10);
  assert.equal((await replica.status()).cursor, null);
  const apply = (after: string | null, cursor: string) =>
    replica.apply({ ...page, after, cursor }, async ({ sql: tx }, q) => {
      tx.run(sql`UPDATE stock SET q=q-${q}`);
    });
  assert.equal(await apply(null, "a"), PageResult.APPLIED);
  assert.equal(await apply(null, "a"), PageResult.REPLAY);
  await apply("a", "b");
  assert.equal(await total(), 3);
  await assert.rejects(apply("a", "c"), /Out-of-order/);
  await replica.apply(
    { after: "b", cursor: "c", entries: [{ id: "remove", value: 1 }] },
    async () => ({ record: "stock", reason: "dirty" }),
  );
  await assert.rejects(
    replica.rebuild(async () => assert.fail("must not reset")),
    /Resolve conflicts/,
  );
  assert.equal((await replica.status()).conflicts.length, 1);
  await assert.rejects(
    replica.resolve("remove", async () => {
      throw Error("keep");
    }),
    /keep/,
  );
  await replica.resolve("remove", async (_, conflict) => {
    assert.equal(conflict.reason, "dirty");
  });
  assert.equal((await replica.status()).conflicts.length, 0);
  await assert.rejects(
    authorizedUnit(access, async ({ sql: tx }) => {
      tx.run(sql`UPDATE stock SET q=0`);
      session.lock();
    }),
    OfflineAccessDenied,
  );
  assert.equal(await total(), 3);
  await session.unlock(other);
  assert.throws(() => replica.status(), OfflineAccessDenied);
  assert.equal(
    (await new Replica(session.require(Permission.SYNC, other), "stock").status()).cursor,
    null,
  );
  await session.unlock(owner);
  assert.equal(
    (await new Replica(session.require(Permission.SYNC, owner), "stock").status()).cursor,
    "c",
  );
});

test("a late confirmation and remote deletion cannot erase a newer local edit", async () => {
  const { RemoteEntity } = await import("@sincpro/mobile/domain/entity/entity");
  const { sqliteDocuments } = await import("@sincpro/mobile/documents");
  const { reconcileDocument, ReplicaBlockage } = await import("@sincpro/mobile/offline");
  class Item extends RemoteEntity {
    label = "";
    static make() {
      return Item.obj<Item>({ label: "first", remoteId: 7 });
    }
  }
  const items = sqliteDocuments(Item, "replica_items");
  const item = Item.make();
  await reconcileDocument(items, item.uuid, item);
  assert.equal(item.isDirty, false);
  const sent = (await items.get(item.uuid))!;
  item.label = "edited";
  await items.save(item);
  await assert.rejects(items.acknowledge(sent), /version/);
  assert.deepEqual(await reconcileDocument(items, item.uuid, null), {
    record: item.uuid,
    reason: ReplicaBlockage.REMOTE_DELETE,
  });
  assert.equal((await items.get(item.uuid))?.label, "edited");
  await items.acknowledge(item);
  await reconcileDocument(items, item.uuid, null);
  assert.equal(await items.get(item.uuid), null);
});

test("a suspended login cannot unlock a register after logout", async () => {
  const wait = Promise.withResolvers<void>();
  const session = new OfflineSession<Permission>(async (identity) => {
    await wait.promise;
    return { ...identity, permissions: [Permission.SELL] };
  });
  const login = session.unlock(owner);
  session.lock();
  wait.resolve();
  await assert.rejects(login, OfflineAccessDenied);
  assert.throws(() => session.require(Permission.SELL, owner), OfflineAccessDenied);
});

test("importing a document with a pending local event aborts the page without echoing a sale", async () => {
  const { RemoteEntity } = await import("@sincpro/mobile/domain/entity/entity");
  const { DomainEvent } = await import("@sincpro/client-framework");
  const { sqliteDocuments } = await import("@sincpro/mobile/documents");
  const { reconcileDocument } = await import("@sincpro/mobile/offline");
  class Sale extends RemoteEntity {
    static make() {
      return Sale.obj<Sale>({ remoteId: 100 });
    }
  }
  class Sold extends DomainEvent {
    static readonly eventName = "shop.sale.v1.sold";
  }
  const sales = sqliteDocuments(Sale, "remote_sales");
  const sale = Sale.make();
  sale.record(Sold);
  const session = new OfflineSession<Permission>(async (identity) => ({
    ...identity,
    permissions: [Permission.SYNC],
  }));
  await session.unlock(owner);
  await prepareReplica();
  const replica = new Replica(session.require(Permission.SYNC, owner), "sales");
  await assert.rejects(
    replica.apply(
      { after: null, cursor: "1", entries: [{ id: sale.uuid, value: sale }] },
      async (unit, item) => reconcileDocument(unit.repository(Sale), item.uuid, item),
    ),
    /enqueue local events/,
  );
  assert.equal((await replica.status()).cursor, null);
  assert.equal(await sales.get(sale.uuid), null);
  await sales.save(sale);
  assert.equal(sale.isDirty, true);
});

test("operators share movement receipts and rebuilding stock resets exactly its checkpoint", async () => {
  await prepareReplica();
  await DBCursor.execAsync(
    "CREATE TABLE shared_inventory(q INTEGER); INSERT INTO shared_inventory VALUES(10)",
  );
  const session = new OfflineSession<Permission>(async (identity) => ({
    ...identity,
    permissions: [Permission.SYNC],
  }));
  const page = {
    after: null,
    cursor: "sales-1",
    entries: [
      { id: "tablet-1", value: 3 },
      { id: "phone-1", value: 4 },
    ],
  };
  const apply = (replica: Replica) =>
    replica.apply(page, async ({ sql: tx }, q) => {
      tx.run(sql`UPDATE shared_inventory SET q=q-${q}`);
    });
  const inventory = async () =>
    (await DBCursor.getFirstAsync<{ q: number }>("SELECT q FROM shared_inventory"))!.q;
  await session.unlock(owner);
  const first = new Replica(session.require(Permission.SYNC, owner), "inventory");
  assert.equal(await apply(first), PageResult.APPLIED);
  const bob = { ...owner, user: "bob" };
  await session.unlock(bob);
  const second = new Replica(session.require(Permission.SYNC, bob), "inventory");
  assert.equal(await apply(second), PageResult.REPLAY);
  assert.equal(await inventory(), 3);
  await assert.rejects(
    second.rebuild(async ({ sql: tx }) => {
      tx.run(sql`UPDATE shared_inventory SET q=10`);
      throw Error("reset");
    }),
    /reset/,
  );
  assert.equal(await inventory(), 3);
  assert.equal(await apply(second), PageResult.REPLAY);
  await second.rebuild(async ({ sql: tx }) => {
    tx.run(sql`UPDATE shared_inventory SET q=10`);
  });
  assert.equal(await apply(second), PageResult.APPLIED);
  assert.equal(await inventory(), 3);
});

test("legacy per-operator receipts survive a migration even when opaque cursors differ", async () => {
  await prepareReplica();
  for (const user of ["ana", "bob"]) {
    const stream = JSON.stringify([
      JSON.stringify([owner.company, owner.register, user]),
      "legacy",
    ]);
    await DBCursor.mutateDatabase("INSERT INTO mobile_replica VALUES(?,?,1)", stream, user);
    for (const id of [user, "same"])
      await DBCursor.mutateDatabase("INSERT INTO mobile_receipt VALUES(?,?)", stream, id);
  }
  await prepareReplica();
  await prepareReplica();
  const session = new OfflineSession<Permission>(async (identity) => ({
    ...identity,
    permissions: [Permission.SYNC],
  }));
  await session.unlock(owner);
  const replica = new Replica(session.require(Permission.SYNC, owner), "legacy");
  assert.equal((await replica.status()).cursor, null);
  const applied: string[] = [];
  await replica.apply(
    {
      after: null,
      cursor: "baseline",
      entries: ["ana", "bob", "same", "new"].map((id) => ({ id, value: id })),
    },
    async (_, id) => {
      applied.push(id);
    },
  );
  assert.deepEqual(applied, ["new"]);
});

test("migration rolls back incompatible legacy conflicts without losing either decision", async () => {
  await prepareReplica();
  for (const user of ["ana", "bob"]) {
    const stream = JSON.stringify([
      JSON.stringify([owner.company, owner.register, user]),
      "disputed",
    ]);
    await DBCursor.mutateDatabase(
      "INSERT INTO mobile_conflict VALUES(?,?,?,?)",
      stream,
      "movement",
      "stock",
      user,
    );
  }
  await assert.rejects(prepareReplica(), /Conflicting legacy/);
  const rows = await DBCursor.getAllAsync<{ stream: string }>(
    "SELECT stream FROM mobile_conflict WHERE id='movement'",
  );
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(JSON.parse(row.stream).length, 2);
});
