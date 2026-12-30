import assert from "node:assert/strict";
import test from "node:test";

import { Money } from "@sincpro/client-framework";
import {
  readAmount,
  sql,
  storeAmount,
  type StoredAmount,
  sumUnits,
} from "@sincpro/mobile/domain/database";
import { DBCursor } from "@sincpro/mobile/infrastructure/database";

test("grouped SQL totals preserve shifts, refunds, currency, scale and integers beyond JS precision", async () => {
  await DBCursor.execAsync(`CREATE TABLE lines(
 shift INTEGER NOT NULL, currency TEXT NOT NULL, scale INTEGER NOT NULL,
 units INTEGER NOT NULL CHECK(typeof(units)='integer'));
 CREATE INDEX by_shift ON lines(shift,currency,scale)`);
  const add = async (shift: number, value: string, currency = "BOB", scale = 2) => {
    const row = storeAmount(new Money(value, currency), scale);
    await DBCursor.mutateDatabase(
      "INSERT INTO lines VALUES(?,?,?,?)",
      shift,
      row.currency,
      row.scale,
      row.units,
    );
  };
  await add(1, "0.10");
  await add(1, "0.20");
  await add(1, "-0.05");
  await add(1, "1.003", "KWD", 3);
  await add(1, "9007199254740993", "JPY", 0);
  await add(2, "42.00");
  const query = sql`SELECT currency,scale,${sumUnits("units")} AS units FROM lines WHERE shift=${1} GROUP BY currency,scale ORDER BY currency,scale`;
  const rows = await DBCursor.getAllAsync<StoredAmount>(query.text, ...query.params);
  assert.deepEqual(
    rows.map((row) => readAmount(row).toJSON()),
    [
      { amount: "0.25", currency: "BOB" },
      { amount: "9007199254740993", currency: "JPY" },
      { amount: "1.003", currency: "KWD" },
    ],
  );
  const plan = await DBCursor.getAllAsync<{ detail: string }>(
    "EXPLAIN QUERY PLAN " + query.text,
    ...query.params,
  );
  assert.ok(plan.some((row) => row.detail.includes("by_shift")));
  const empty = sql`SELECT ${sumUnits("units")} AS units FROM lines WHERE shift=${3}`;
  assert.equal(
    (await DBCursor.getFirstAsync<{ units: string }>(empty.text, ...empty.params))?.units,
    "0",
  );
  await add(1, "92233720368547758.07");
  await assert.rejects(DBCursor.getAllAsync(query.text, ...query.params), /integer overflow/);
});

test("the module must choose rounding and exact integer representation", () => {
  for (const amount of ["-92233720368547758.08", "92233720368547758.07", "0.00", "-0.01"]) {
    const value = new Money(amount, "BOB");
    assert.deepEqual(readAmount(storeAmount(value, 2)).toJSON(), value.toJSON());
  }
  for (const scale of [-1, 1.5, 19, NaN])
    assert.throws(() => storeAmount(new Money("1", "JPY"), scale), /scale/);
  assert.throws(() => storeAmount(new Money("1.001", "BOB"), 2), /Round/);
  assert.throws(() => storeAmount(new Money("92233720368547758.08", "BOB"), 2), /range/);
  for (const units of ["", "2.5", "1e2", "9223372036854775808", 2 as unknown as string])
    assert.throws(() => readAmount({ units, scale: 2, currency: "BOB" }));
  assert.throws(() => sumUnits("units) FROM lines --"));
});
