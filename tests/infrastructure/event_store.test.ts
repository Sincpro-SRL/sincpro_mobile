import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import type { StoredMessage, StoredState } from "@sincpro/client-framework";

import { eventStore } from "../../sincpro_mobile/adapters/repositories/sqlite_event_store.ts";
import type { EventRecord } from "../../sincpro_mobile/domain/events/index.ts";
import MIGRATIONS from "../../sincpro_mobile/entrypoints/db/migrations.ts";
import { DBCursor } from "../../sincpro_mobile/infrastructure/database/index.ts";

/** The stored messages in `state`, newest first: what the event screens read of it. */
async function inState(state: StoredState): Promise<EventRecord[]> {
  const page = await eventStore.search({
    selection: { field: "state", operator: "=", value: state },
    pagination: { limit: 500 },
  });
  return page.rows;
}

let tableReady = false;

async function storedEventsTable(): Promise<void> {
  if (tableReady) return;
  const migration = MIGRATIONS.find((one) => one.name === "stored_events");
  assert.ok(migration, "the stored_events migration exists");
  await migration.migrationFn();
  tableReady = true;
}

function message(
  id: string,
  overrides: Partial<StoredMessage> & { name?: string; publishedAt?: string } = {},
): StoredMessage {
  const {
    name = "test.thing.v1.happened",
    publishedAt = new Date().toISOString(),
    ...rest
  } = overrides;
  return {
    kind: "event",
    answer: null,
    envelope: { name, id, correlationId: `flow-${id}`, causationId: null, publishedAt },
    payload: { value: id },
    state: "pending",
    attempts: 0,
    retryAt: null,
    reached: [],
    failures: [],
    ...rest,
  };
}

beforeEach(async () => {
  await storedEventsTable();
  await eventStore.clear();
  eventStore.useCatalog(() => undefined);
});

test("next answers the oldest waiting message in the order added, but those skipped", async () => {
  await eventStore.add(message("b"));
  await eventStore.add(message("a"));
  await eventStore.add(message("c", { state: "delivered" }));
  assert.equal((await eventStore.next(new Set()))?.envelope.id, "b");
  assert.equal((await eventStore.next(new Set(["b"])))?.envelope.id, "a");
  assert.equal(await eventStore.next(new Set(["b", "a"])), undefined);
});

test("a message keeps its envelope and values, and adding it twice keeps it once", async () => {
  const kept = message("m-1", { name: "shop.order.v1.paid" });
  await eventStore.add(kept);
  await eventStore.add({ ...kept, payload: { value: "other" } });
  assert.deepEqual(await eventStore.next(new Set()), kept);
  assert.equal(await eventStore.count(), 1);
});

test("save writes how the delivery went; a settled message is no longer next", async () => {
  await eventStore.add(message("m-2"));
  const head = (await eventStore.next(new Set()))!;
  await eventStore.save({
    ...head,
    state: "pending",
    attempts: 1,
    retryAt: "2026-01-01T00:00:00.000Z",
    reached: ["shop"],
    failures: [
      { boundedContext: "mail", kind: "unavailable", reason: "UNAVAILABLE", message: "down" },
    ],
  });
  const again = (await eventStore.next(new Set()))!;
  assert.equal(again.attempts, 1);
  assert.equal(again.retryAt, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(again.reached, ["shop"]);
  assert.equal(again.failures[0]?.boundedContext, "mail");

  await eventStore.save({ ...again, state: "delivered", retryAt: null, failures: [] });
  assert.equal(await eventStore.next(new Set()), undefined);
  const [record] = await eventStore.byIds(["m-2"]);
  assert.equal(record?.state, "delivered");
  assert.ok(record?.settledAt, "a settled message says when");
});

test("add joins the transaction that is open: rolled back, nothing is kept", async () => {
  await assert.rejects(
    DBCursor.transaction(async () => {
      await eventStore.add(message("in-tx"));
      throw new Error("the aggregate failed to save");
    }),
    /failed to save/,
  );
  assert.equal(await eventStore.count(), 0);
  await DBCursor.transaction(async () => {
    await eventStore.add(message("committed"));
  });
  assert.equal(await eventStore.count(), 1);
});

test("a retry sends a set-aside message back once, without the parties that failed", async () => {
  await eventStore.add(
    message("failed", {
      state: "set_aside",
      attempts: 3,
      reached: ["shop", "mail"],
      failures: [
        { boundedContext: "mail", kind: "invalid", reason: "INVALID", message: "no email" },
      ],
    }),
  );
  await eventStore.add(message("fine", { state: "delivered" }));
  assert.equal(await eventStore.retry(["failed", "fine"]), 1);
  assert.equal(await eventStore.retry(["failed"]), 0, "the same failure is retried once");
  const back = (await eventStore.next(new Set()))!;
  assert.equal(back.envelope.id, "failed");
  assert.equal(back.attempts, 0);
  assert.deepEqual(back.reached, ["shop"]);
  assert.deepEqual(back.failures, []);
});

test("screens read records newest first, bounded, with the class's label and the error", async () => {
  eventStore.useCatalog((name) =>
    name === "shop.order.v1.paid" ? { label: { es: "Pedido pagado" } } : undefined,
  );
  await eventStore.add(message("old", { name: "shop.order.v1.paid" }));
  await eventStore.add(
    message("new", {
      state: "set_aside",
      failures: [
        { boundedContext: "mail", kind: "invalid", reason: "INVALID", message: "no email" },
      ],
    }),
  );
  const recent = (await eventStore.search({ pagination: { limit: 1 } })).rows;
  assert.deepEqual(
    recent.map((record) => [record.id, record.label, record.error]),
    [["new", "test.thing.v1.happened", "no email"]],
  );
  const [old] = eventStore.findByIdsSync(["old"]);
  assert.equal(old?.label, "Pedido pagado");
  assert.deepEqual(
    (await inState("set_aside")).map((record) => record.id),
    ["new"],
  );
});

test("the failed ones' retention deletes only those set aside before the cutoff", async () => {
  const past = "2026-01-01T00:00:00.000Z";
  await eventStore.add(message("failed-old", { state: "set_aside", publishedAt: past }));
  await eventStore.add(message("delivered-old", { state: "delivered", publishedAt: past }));
  await eventStore.add(message("pending-old", { publishedAt: past }));
  await eventStore.add(message("failed-new", { state: "set_aside", publishedAt: past }));
  await DBCursor.mutateDatabase(
    "UPDATE stored_events SET settled_at = ? WHERE id = ?",
    past,
    "failed-old",
  );
  await eventStore.pruneFailedBefore("2026-06-01T00:00:00.000Z");
  assert.deepEqual(
    (await eventStore.search({ pagination: { limit: 10 } })).rows
      .map((record) => record.id)
      .sort(),
    ["delivered-old", "failed-new", "pending-old"],
  );
});

test("emptying takes the states it is given, whatever their age, and says how many", async () => {
  await eventStore.add(message("delivered", { state: "delivered" }));
  await eventStore.add(message("failed", { state: "set_aside" }));
  await eventStore.add(message("pending"));
  assert.equal(await eventStore.clearIn(["delivered", "set_aside"]), 2);
  assert.deepEqual(
    (await eventStore.search({ pagination: { limit: 10 } })).rows.map((record) => record.id),
    ["pending"],
  );
  assert.equal(await eventStore.clearIn([]), 0);
});

test("retention deletes only delivered messages published before the cutoff", async () => {
  const past = "2026-01-01T00:00:00.000Z";
  await eventStore.add(message("delivered-old", { state: "delivered", publishedAt: past }));
  await eventStore.add(message("pending-old", { publishedAt: past }));
  await eventStore.add(message("failed-old", { state: "set_aside", publishedAt: past }));
  await eventStore.add(message("delivered-new", { state: "delivered" }));
  await eventStore.pruneDeliveredBefore("2026-06-01T00:00:00.000Z");
  assert.deepEqual(
    (await eventStore.search({ pagination: { limit: 10 } })).rows
      .map((record) => record.id)
      .sort(),
    ["delivered-new", "failed-old", "pending-old"],
  );
});

test("a stale retry cannot reopen a later failure on the same message", async () => {
  const { commonBoundedContext, CommandRetryEvents, CommandResendEvent } =
    await import("@sincpro/mobile/services");
  const original = message("shipment", {
    state: "set_aside",
    failures: [
      { boundedContext: "shipping", kind: "unavailable", reason: "DOWN", message: "down" },
    ],
  });
  await eventStore.add(original);
  const [reviewed] = await eventStore.byIds(["shipment"]);
  await eventStore.save({
    ...original,
    failures: [
      {
        boundedContext: "shipping",
        kind: "invalid",
        reason: "BAD_INPUT",
        message: "invalid",
      },
    ],
  });
  assert.equal(await commonBoundedContext.execute(new CommandRetryEvents([reviewed])), 0);
  await commonBoundedContext.execute(new CommandResendEvent(reviewed));
  const [current] = await eventStore.byIds(["shipment"]);
  assert.equal(current.state, "set_aside");
  assert.equal(await eventStore.retry([current]), 1);
});

test("manual recovery cannot replay an ambiguous write or copy its old pending selection", async () => {
  const { commonBoundedContext, CommandRetryEvents, CommandResendEvent } =
    await import("@sincpro/mobile/services");
  const original = message("payment", { kind: "command" });
  await eventStore.add(original);
  const [pending] = await eventStore.byIds(["payment"]);
  await eventStore.save({
    ...original,
    state: "set_aside",
    failures: [
      {
        boundedContext: "payments",
        kind: "unknown_outcome",
        reason: "INVALID_OPERATION_RESPONSE",
        message: "invalid response",
      },
    ],
  });
  const [held] = await eventStore.byIds(["payment"]);
  await commonBoundedContext.execute(new CommandResendEvent(pending));
  assert.equal(await eventStore.count(), 1);
  assert.equal(await commonBoundedContext.execute(new CommandRetryEvents([held])), 0);
  await commonBoundedContext.execute(new CommandResendEvent(held));
  assert.equal(await eventStore.retry(["payment"]), 0);
  assert.deepEqual(await eventStore.byIds(["payment"]), [held]);
});

test("only a delivered message can be copied as a fresh delivery", async () => {
  const { commonBoundedContext, CommandResendEvent } =
    await import("@sincpro/mobile/services");
  const original = message("receipt");
  await eventStore.add(original);
  const [pending] = await eventStore.byIds(["receipt"]);
  await commonBoundedContext.execute(new CommandResendEvent(pending));
  assert.equal(await eventStore.count(), 1);
  await eventStore.save({ ...original, state: "delivered" });
  const [delivered] = await eventStore.byIds(["receipt"]);
  await commonBoundedContext.execute(new CommandResendEvent(delivered));
  const rows = (await eventStore.search()).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].causationId, delivered.id);
  assert.deepEqual(rows[0].payload, delivered.payload);
});

test("upgrading quarantines older pending requests with an unknown outcome", async () => {
  const held = message("lost", {
    failures: [
      {
        boundedContext: "billing",
        kind: "unknown_outcome",
        reason: "UNKNOWN_OUTCOME",
        message: "timeout",
      },
    ],
  });
  await eventStore.add(held);
  await eventStore.add(message("next"));
  await MIGRATIONS.find(
    (step) => step.name === "stored_events_reconcile_unknown",
  )!.migrationFn();
  assert.equal((await eventStore.byIds(["lost"]))[0].state, "set_aside");
  assert.equal(await eventStore.retry(["lost"]), 0);
  assert.equal((await eventStore.next(new Set()))?.envelope.id, "next");
});

test("unreadable failure histories cannot block startup or allow a second charge", async () => {
  for (const history of ["{", "null", '["bad"]', "[null]", "[{}]"]) {
    await eventStore.add(message(history));
    await DBCursor.mutateDatabase(
      "UPDATE stored_events SET failures=? WHERE id=?",
      history,
      history,
    );
    await MIGRATIONS.find(
      (step) => step.name === "stored_events_reconcile_unknown",
    )!.migrationFn();
    const [record] = await eventStore.byIds([history]);
    assert.equal(record.state, "set_aside");
    assert.equal(record.failures[0].kind, "unknown_outcome");
    assert.equal(await eventStore.retry([history]), 0);
  }
});
