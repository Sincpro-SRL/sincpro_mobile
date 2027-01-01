import assert from "node:assert/strict";
import test from "node:test";

import { isQuery } from "@sincpro/client-framework";
import { keyFieldOf, nameFieldOf, queryOf } from "@sincpro/client-framework/records";
import { fromRows, plain, resource } from "@sincpro/criteria";
import { localRecords } from "@sincpro/mobile/entrypoints/ui/local_records";
import { type RecordKey, RecordSession, recordTrail } from "@sincpro/mobile/records";
import { commonBoundedContext } from "@sincpro/mobile/services";

import type { InstallmentView } from "../../examples/collections/installment-view";
import { createInstallments, Installment } from "../../examples/collections/installments";
import {
  type InstallmentDTO,
  serviceInstallments,
} from "../../examples/collections/service-installments";

async function verifyPages<Row extends object, Key extends RecordKey>(
  view: InstallmentView<Row, Key>,
) {
  const page = view.source.read(view.byConcept().limit(1));
  await page.load();
  assert.deepEqual(
    page.rows.map((row) => view.model(row).concept),
    ["Enero"],
  );
  assert.equal(page.hasMore, true);
  await page.more();
  assert.deepEqual(
    page.rows.map((row) => view.model(row).concept),
    ["Enero", "Febrero"],
  );
  assert.equal(page.hasMore, false);
  const filtered = await view.source.page(view.byConcept("Febrero"));
  assert.deepEqual(
    filtered.rows.map((row) => view.model(row).concept),
    ["Febrero"],
  );
  assert.deepEqual(filtered.dropped, []);
}

async function editFirst<Row extends object, Key extends RecordKey>(
  view: InstallmentView<Row, Key>,
  key: Key,
) {
  const { records, source } = view;
  const page = await source.page();
  const row = page.rows.find((entry) => records.key(entry) === key);
  assert.ok(row);
  assert.deepEqual(view.model(row), { id: key, concept: "Enero", amount: "BOB 15.00" });
  const session = new RecordSession(records, recordTrail(page.rows, records.key));
  await session.open(key);
  session.change({ concept: "Primera" });
  const before = session.snapshot().record;
  assert.ok(before);
  assert.equal(view.model(before).concept, "Enero");
  assert.equal(await session.save(), true);
  const saved = session.snapshot().record;
  assert.ok(saved);
  assert.equal(view.model(saved).concept, "Primera");
  assert.equal(view.model(saved).amount, "BOB 15.00");
  assert.equal(view.model(await records.read(key)).concept, "Primera");
}

test("one local entity opens by number from a list or lookup, writes by UUID and keeps its methods", async () => {
  const model = createInstallments();
  const { records, source, repository } = model;
  const first = Installment.obj<Installment>({ number: 0, name: "Enero", cents: 1500 });
  const next = Installment.obj<Installment>({ number: 2, name: "Febrero", cents: 500 });
  await repository.save([first, next]);
  assert.equal(records.meta.identity, "uuid");
  assert.equal(keyFieldOf(records.meta), "number");
  assert.equal(nameFieldOf(records.meta), "name");
  assert.ok(isQuery(records.get(0)));
  assert.ok(isQuery(records.search({})));
  const page = source.read({ order: [{ field: "number" }] });
  await page.load();
  const trail = recordTrail(page.rows, records.key);
  assert.deepEqual(trail, [0, 2]);
  assert.equal(page.rows[0].amount(), "BOB 15.00");
  const [choice] = await records.find("Enero");
  assert.equal(records.key(choice), 0);
  assert.equal(choice.amount(), "BOB 15.00");
  const original = await queryOf(commonBoundedContext, records.get(0)).run();
  assert.ok(original instanceof Installment);
  assert.equal(original.uuid, first.uuid);
  const concurrent = new RecordSession(records, trail);
  await concurrent.open(0);
  assert.deepEqual(plain(model.byConcept()).order, [{ field: "name" }, { field: "number" }]);
  await verifyPages(model);
  await editFirst(model, 0);
  assert.equal((await repository.get(first.uuid))?.name, "Primera");
  assert.equal((await repository.get(next.uuid))?.name, "Febrero");
  concurrent.change({ concept: "Conflicto" });
  assert.equal(await concurrent.save(), false);
  assert.equal(concurrent.snapshot().failure?.kind, "conflict");
  assert.equal(concurrent.snapshot().draft?.concept, "Conflicto");
  assert.equal((await records.read(0)).name, "Primera");
});

test("a list cannot accidentally open the UUID of an entity addressed by number", () => {
  const bus = commonBoundedContext;
  const wrong = localRecords(Installment, {
    bus,
    draft: () => ({}),
    save: () => {
      throw new Error("Unexpected save");
    },
    key: (row) => row.uuid,
  });
  assert.throws(() => wrong.key(Installment.obj<Installment>()), /configured key number/);
});

test("the same list and editor accept plain service DTOs and a different key type", async () => {
  let row: InstallmentDTO = {
    id: "D-0001",
    description: "Enero",
    formattedBalance: "BOB 15.00",
    version: 7,
  };
  const view = serviceInstallments({
    async read(id) {
      assert.equal(id, row.id);
      return row;
    },
    async search(query, signal) {
      return resource(
        fromRows([{ ...row, id: "D-0002", description: "Febrero" }, row], { identity: "id" }),
      ).page(query, signal);
    },
    async rename(id, version, description) {
      assert.equal(id, row.id);
      assert.equal(version, 7);
      row = { ...row, description, version: version + 1 };
      return row;
    },
  });
  assert.deepEqual(plain(view.byConcept()).order, [
    { field: "description" },
    { field: "id" },
  ]);
  await verifyPages(view);
  await editFirst(view, "D-0001");
  assert.equal(row.version, 8);
});
