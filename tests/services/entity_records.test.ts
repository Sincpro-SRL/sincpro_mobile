import assert from "node:assert/strict";
import test from "node:test";

import {
  defineMeta,
  entity,
  type EntityOperations,
  field,
  MemoryRepository,
  type OperationTransport,
  type Records,
  records,
} from "@sincpro/client-framework";
import { repositoryChecks } from "@sincpro/client-framework/testing";
import {
  DocumentRecords,
  type DocumentRepository,
  sqliteDocuments,
} from "@sincpro/mobile/documents";
import { Entity } from "@sincpro/mobile/domain/entity";
import { metaOf } from "@sincpro/mobile/domain/reads";
import {
  editableRecords,
  type RecordKey,
  RecordSession,
  recordTrail,
} from "@sincpro/mobile/records";

class Due extends Entity {
  number = 0;
  concept = "";
  cents = 0;

  static override DEFAULT_GET_ID() {
    return "number" satisfies keyof Due;
  }
  amount() {
    return `BOB ${(this.cents / 100).toFixed(2)}`;
  }
}
class Ticket extends Entity {
  title = "";
}

const dueEntity = entity<Due>("payments:due", { model: "Due", meta: metaOf(Due) });
const ticketEntity = entity<Ticket>("support:ticket", {
  model: "Ticket",
  meta: metaOf(Ticket),
});
const documents = {
  dues: sqliteDocuments(Due, "entity_record_dues"),
  tickets: sqliteDocuments(Ticket, "entity_record_tickets"),
};
const nobody: OperationTransport = {
  call: () => Promise.reject(new Error("a server was asked")),
};
const due = (number: number, concept: string) =>
  Due.obj<Due>({ number, concept, cents: 1500 });

/** The table with these documents and no other. */
async function holding<T extends Entity>(
  repository: DocumentRepository<T>,
  rows: readonly T[],
) {
  await repository.remove((await repository.fetchAll()).toArray());
  await repository.save(rows.map((row) => row.clone()));
}

test("SQLite keeps what every repository of records keeps", async (context) => {
  const checks = [
    ...(await repositoryChecks<Ticket>({
      entity: ticketEntity,
      holding: async (rows) => {
        await holding(documents.tickets, rows);
        return new DocumentRecords(documents.tickets);
      },
      rows: ["Alpha", "Beta", "Gamma"].map((title) => Ticket.obj<Ticket>({ title })),
      orderBy: "title",
      change: { title: "Alpha, closed" },
      fresh: { title: "Delta" },
    })),
    // One whose key is a number, zero among them.
    ...(await repositoryChecks<Due, number>({
      entity: dueEntity,
      holding: async (rows) => {
        await holding(documents.dues, rows);
        return new DocumentRecords<Due, number>(documents.dues);
      },
      rows: [due(0, "January"), due(1, "February"), due(2, "March")],
      orderBy: "concept",
      change: { concept: "January 2027" },
      fresh: { number: 3, concept: "April" },
    })),
  ];
  assert.equal(checks.length, 18);
  for (const { name, check } of checks) await context.test(name, check);
});

test("a record of SQLite is the entity itself, and storing it leaves the one on screen as it was", async () => {
  await holding(documents.dues, [due(0, "January")]);
  const access = records(dueEntity, new DocumentRecords<Due, number>(documents.dues)).access(
    nobody,
  );

  const { record } = await access.get("0");
  assert.ok(record instanceof Due);
  assert.equal(record.amount(), "BOB 15.00");
  await access.save({
    id: "0",
    original: record as never,
    form: record as never,
    values: { concept: "Enero" },
    changed: ["concept"],
    draft: null,
  });
  assert.equal(record.concept, "January");
  assert.equal((await access.get("0")).record.concept, "Enero");
});

/** The same editor, whoever has the records. */
async function renames<T extends { concept: string }, K extends RecordKey>(
  held: Records<T, EntityOperations>,
  key: K,
) {
  const editable = editableRecords<T, { concept: string }, K>(held, {
    draft: ({ concept }) => ({ concept }),
    validate: ({ concept }) =>
      concept.trim() ? [] : [{ id: "concept", label: "Concept", message: "Write one." }],
  });
  const source = editable.list({ order: [{ field: "concept" }] } as never);
  const page = source.read();
  await page.load();
  const trail = recordTrail(page.rows, editable.key);
  assert.ok(trail.includes(key));

  const session = new RecordSession(editable, trail);
  const another = new RecordSession(editable, trail);
  await session.open(key);
  await another.open(key);
  session.change({ concept: "" });
  assert.equal(await session.save(), false, "a rule of the screen");
  session.change({ concept: "January 2027" });
  assert.equal(await session.save(), true);
  assert.equal(session.snapshot().record?.concept, "January 2027");

  another.change({ concept: "Mine" });
  assert.equal(await another.save(), false);
  assert.equal(another.snapshot().failure?.kind, "conflict");
  assert.equal(another.snapshot().draft?.concept, "Mine", "what was typed stays");
}

test("mobile's list and editor work over a table of the phone and over any other records", async () => {
  await holding(documents.dues, [due(0, "January"), due(1, "February")]);
  await renames(records(dueEntity, new DocumentRecords<Due, number>(documents.dues)), 0);

  type PaidDue = { id: string; concept: string; version: number };
  const paidDueEntity = entity<PaidDue>("payments:paid_due", {
    model: "PaidDue",
    meta: defineMeta({
      aggregate: "PaidDue",
      identity: "id",
      fields: { id: field.text(), concept: field.text(), version: field.integer() },
    }),
  });
  const atTheBank = new MemoryRepository(paidDueEntity, [
    { id: "D-1", concept: "January", version: 1 },
    { id: "D-2", concept: "February", version: 1 },
  ]);
  await renames(records(paidDueEntity, atTheBank), "D-1");
});

test("records of a service say who has to answer them", async () => {
  const served = records(ticketEntity, {
    get: {
      identity: "support.GetTicket",
      role: "get",
      query: true,
      entities: ["Ticket"],
      targets: { Ticket: "id" },
    },
  });
  const ticket = Ticket.obj<Ticket>({ title: "Alpha" });
  await assert.rejects(
    editableRecords(served, { draft: ({ title }) => ({ title }) }).read(ticket.uuid),
    /Nobody answers support.GetTicket: give editableRecords its `operations`/,
  );
  const answered = editableRecords(served, {
    draft: ({ title }) => ({ title }),
    operations: { call: async () => ({ ticket }) as never },
  });
  assert.equal(await answered.read(ticket.uuid), ticket);
});
