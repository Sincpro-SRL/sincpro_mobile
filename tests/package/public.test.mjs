import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { BoundedContext } from "@sincpro/client-framework";
import { createMobileComposer, createRuntime } from "@sincpro/mobile/composer";
import { defineRecords, RecordBatch, RecordSession } from "@sincpro/mobile/records";
import { testContext } from "@sincpro/mobile/testing";
import { MemoryDocumentDatabase } from "@sincpro/mobile/testing/sqlite";

test("the published headless entries load in Node without Expo, TS loaders or native stubs", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../../dist/package.json", import.meta.url), "utf8"),
  );
  assert.equal(manifest.type, "module");
  const source = new BoundedContext("sample");
  assert.notEqual(testContext(source).bus, source);
  const batch = new RecordBatch();
  const result = await batch.run([1, 1, 2], async (key) => key);
  assert.equal(result.done, 2);
  assert.equal(typeof createRuntime, "function");
  assert.equal(typeof createMobileComposer, "function");
  assert.equal(typeof defineRecords, "function");
  assert.equal(typeof RecordSession, "function");
  assert.deepEqual(await new MemoryDocumentDatabase().store("notes").list(), []);
});

test("two projects can exercise the same Entity, SQL predicates and optimistic writes independently", async () => {
  const { Entity } = await import("@sincpro/mobile/domain/entity");
  const { StaleAggregate } = await import("@sincpro/mobile/exceptions");
  class Memo extends Entity {
    title = "";
  }
  const db = new MemoryDocumentDatabase();
  const first = db.repository(Memo, "memos", { columns: { title: (m) => m.title } });
  const second = new MemoryDocumentDatabase().repository(Memo, "memos");
  const memo = Memo.obj({ title: "Inicial" });
  await first.save([memo]);
  assert.ok(memo.uuid);
  assert.equal(await second.get(memo.uuid), null);
  const stale = await first.get(memo.uuid);
  memo.title = "Actualizado";
  await first.save([memo]);
  stale.title = "Anterior";
  await assert.rejects(first.save([stale]), StaleAggregate);
  const result = await first.search({
    selection: { field: "title", operator: "=", value: "Actualizado" },
  });
  assert.ok(result.toArray()[0] instanceof Memo);
  assert.equal(result.toArray()[0].version, memo.version);
});
