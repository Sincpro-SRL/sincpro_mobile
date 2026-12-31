import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import { DBCursor } from "@sincpro/mobile/infrastructure/database";
import {
  type BackupOptions,
  exportBackup,
  OfflineSession,
  restoreBackup,
} from "@sincpro/mobile/offline";

test("encrypted recovery checks ownership, schema and corruption before restoring pending work", async () => {
  const owner = { user: "ana", company: "shop", register: "1" };
  const session = new OfflineSession(async (identity) => ({
    ...identity,
    permissions: ["backup"],
  }));
  await session.unlock(owner);
  const key = () => randomBytes(32) as unknown as BackupOptions["key"];
  const options: BackupOptions = {
    key: key(),
    schema: 7,
    access: session.require("backup", owner),
    belongsTo: (db, operator) =>
      db.getFirstSync<{ company: string }>("SELECT company FROM pending")?.company ===
      operator.company,
  };
  await DBCursor.execAsync(
    "PRAGMA user_version=7; CREATE TABLE pending(company TEXT,amount TEXT,seq INTEGER); INSERT INTO pending VALUES('shop','123456789012345678.23',42)",
  );
  const archive = await exportBackup(options);
  assert.equal(Buffer.from(archive).includes("123456789012345678.23"), false);
  await assert.rejects(restoreBackup(options, archive), /empty installation/);
  await DBCursor.execAsync("DROP TABLE pending");
  const broken = Uint8Array.from(archive);
  broken[20] ^= 1;
  await assert.rejects(restoreBackup(options, broken));
  await assert.rejects(restoreBackup({ ...options, key: key() }, archive));
  await assert.rejects(restoreBackup({ ...options, schema: 8 }, archive));
  await assert.rejects(
    restoreBackup({ ...options, belongsTo: () => false }, archive),
    /owner/,
  );
  await restoreBackup(options, archive);
  assert.deepEqual(
    { ...(await DBCursor.getFirstAsync<object>("SELECT * FROM pending")) },
    { company: "shop", amount: "123456789012345678.23", seq: 42 },
  );
  const { saveBackup } = await import("@sincpro/mobile/offline");
  let verified = 0,
    discarded = 0;
  const destination = (truncate: boolean) => ({
    async stage(data: Uint8Array) {
      return {
        async read() {
          return truncate ? data.subarray(1) : data;
        },
        async publish(time: number) {
          verified = time;
        },
        async discard() {
          discarded++;
        },
      };
    },
  });
  await assert.rejects(saveBackup(options, destination(true)), /Incomplete/);
  assert.equal(discarded, 1);
  assert.equal(verified, 0);
  assert.equal(await saveBackup(options, destination(false)), verified);
  session.lock();
  await assert.rejects(exportBackup(options), /locked/);
});
