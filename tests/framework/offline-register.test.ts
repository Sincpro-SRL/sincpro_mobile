import assert from "node:assert/strict";
import test from "node:test";

import { BoundedContext, Command, Feature, Money } from "@sincpro/client-framework";
import {
  readAmount,
  sql,
  storeAmount,
  type StoredAmount,
  sumUnits,
} from "@sincpro/mobile/domain/database";
import { DBCursor, sqliteTransaction } from "@sincpro/mobile/infrastructure/database";
import { CronWorker } from "@sincpro/mobile/infrastructure/workers";
test("a retry after a failed outbox insert records one exact cash sale", async () => {
  await DBCursor.execAsync(`CREATE TABLE cash(id TEXT PRIMARY KEY, units INTEGER NOT NULL CHECK(typeof(units)='integer'), currency TEXT, scale INTEGER);
 CREATE TABLE pending(id TEXT PRIMARY KEY);
 INSERT INTO pending VALUES ('sale-1')`);
  class CommandRecordSale extends Command<string> {
    constructor(readonly id: string) {
      super();
    }
  }
  let attempts = 0;
  const salesBoundedContext = new BoundedContext("sales");
  salesBoundedContext.feature(CommandRecordSale)(
    class RecordSale extends Feature<CommandRecordSale, string> {
      execute({ id }: CommandRecordSale) {
        attempts++;
        return sqliteTransaction((tx) => {
          const { units, currency, scale } = storeAmount(new Money("10.20", "BOB"), 2);
          tx.run(sql`INSERT INTO cash VALUES (${id},${units},${currency},${scale})`);
          tx.run(sql`INSERT INTO pending VALUES (${id})`);
          return id;
        });
      }
    },
  );
  const worker = new CronWorker("pending-sale", async () => {
    assert.equal(
      await salesBoundedContext.execute(new CommandRecordSale("sale-1")),
      "sale-1",
    );
  });
  assert.deepEqual(await Promise.all([worker.runOnce(), worker.runOnce()]), [false, false]);
  assert.equal(attempts, 1);
  assert.equal((await DBCursor.getAllAsync("SELECT * FROM cash")).length, 0);
  await DBCursor.mutateDatabase("DELETE FROM pending");
  assert.deepEqual(await Promise.all([worker.runOnce(), worker.runOnce()]), [true, true]);
  assert.equal(attempts, 2);
  const query = sql`SELECT ${sumUnits("units")} AS units,currency,scale FROM cash GROUP BY currency,scale`;
  const rows = await DBCursor.getAllAsync<StoredAmount>(query.text, ...query.params);
  assert.deepEqual(
    rows.map((r) => readAmount(r).toJSON()),
    [{ amount: "10.20", currency: "BOB" }],
  );
  assert.equal((await DBCursor.getAllAsync("SELECT * FROM pending")).length, 1);
});
