import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { DBCursor } from "@sincpro/mobile/infrastructure/database";
import { OfflineAccessDenied, OfflineSession } from "@sincpro/mobile/offline";

import {
  CommandClose,
  CommandSell,
  CommandSetPrice,
  currency,
  Payment,
  Permission,
  ReadPrice,
  ReadSale,
  scale,
} from "./domain";
import { registerPos } from "./services";

const scenario = JSON.parse(readFileSync(join(__dirname, "scenario.json"), "utf8"));
const schema = readFileSync(join(__dirname, "infrastructure/schema.sql"), "utf8");
const owner = { company: "store", register: "first", user: "ana" };
const boot = async () => {
  await DBCursor.execAsync(schema);
  const session = new OfflineSession(async (identity) => ({
    ...identity,
    permissions: Object.values(Permission),
  }));
  await session.unlock(owner);
  return { session, posBoundedContext: registerPos(session) };
};

test("checkout freezes prices and closes each sale once across restarts and failed writes", async () => {
  const { session, posBoundedContext } = await boot();
  const { sku, price, laterPrice, closing } = scenario;
  assert.equal(scenario.currency, currency);
  assert.equal(scenario.scale, scale);
  await assert.rejects(
    posBoundedContext.execute(new CommandSell(owner, "unknown", sku, Payment.CASH)),
    /Unknown product/,
  );
  await posBoundedContext.execute(new CommandSetPrice(owner, sku, price));
  const commands = scenario.sales.map(
    ({ id, payment }: { id: string; payment: Payment }) =>
      new CommandSell(owner, id, sku, payment),
  ) as CommandSell[];
  const receipts = await Promise.all(
    [...commands, commands[0]].map((command) => posBoundedContext.execute(command)),
  );
  assert.deepEqual(
    receipts.map((receipt) => receipt.number),
    [1, 2, 3, 1],
  );
  await assert.rejects(
    posBoundedContext.execute(new CommandSell(owner, commands[0].id, sku, Payment.CARD)),
    /already used/,
  );
  await posBoundedContext.execute(new CommandSetPrice(owner, sku, laterPrice));
  assert.equal((await posBoundedContext.execute(new ReadPrice(owner, sku))).units, "2000");
  assert.equal((await posBoundedContext.execute(commands[0])).units, "1500");
  session.lock();
  await assert.rejects(
    posBoundedContext.execute(new ReadSale(owner, commands[0].id)),
    OfflineAccessDenied,
  );
  const restarted = await boot();
  const bus = restarted.posBoundedContext;
  assert.deepEqual(await bus.execute(new ReadSale(owner, commands[0].id)), receipts[0]);
  await DBCursor.execAsync(
    "CREATE TRIGGER interrupt_close BEFORE UPDATE OF closing ON pos_sale BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  const close = new CommandClose(owner, closing.id);
  await assert.rejects(bus.execute(close), /interrupted/);
  assert.equal(await DBCursor.getFirstAsync("SELECT id FROM pos_closing"), null);
  await DBCursor.execAsync("DROP TRIGGER interrupt_close");
  const [first, replay] = await Promise.all([bus.execute(close), bus.execute(close)]);
  assert.deepEqual(first, closing);
  assert.deepEqual(replay, closing);
  await assert.rejects(bus.execute(new CommandClose(owner, "empty")), /No open sales/);
  const other = { ...owner, company: "someone-else" };
  await restarted.session.unlock(other);
  await assert.rejects(bus.execute(new ReadSale(other, commands[0].id)), /Unknown sale/);
  await assert.rejects(bus.execute(new ReadPrice(other, sku)), /Unknown product/);
  await assert.rejects(bus.execute(commands[0]), OfflineAccessDenied);
});
