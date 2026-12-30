import assert from "node:assert/strict";
import test from "node:test";

import { changeFeed } from "@sincpro/client-framework";
import { RecordActionScope, RecordWorkspace } from "@sincpro/mobile/records";
import { MemoryDocumentDatabase } from "@sincpro/mobile/testing/sqlite";

import { Account, collections, documentStore, Member, Payment, seed } from "./model";

async function fixture() {
  const db = new MemoryDocumentDatabase();
  const ports = {
    payments: db.repository(Payment, "payments"),
    members: db.repository(Member, "members"),
    accounts: db.repository(Account, "accounts"),
  };
  const rows = seed();
  await ports.payments.save(rows.payment);
  await ports.members.save(rows.member);
  await ports.accounts.save(rows.account);
  const stores = {
    payments: documentStore(Payment, ports.payments),
    members: documentStore(Member, ports.members),
    accounts: documentStore(Account, ports.accounts),
  };
  const feed = changeFeed();
  return {
    ports,
    stores,
    feed,
    rows,
    model: collections(stores),
    workspace: new RecordWorkspace(feed),
  };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
test("offline collection, versioned allocation, approval and independent member draft survive reopening SQLite", async () => {
  const { stores, model, workspace, rows } = await fixture();
  workspace.setOnline(false);
  const payment = await workspace.open(model.payments, rows.payment.uuid);
  const member = await workspace.open(model.members, rows.member.uuid);
  const first = payment.snapshot().record!;
  const [due] = first.dues;
  const remove = model.remove(due).offer(first)!;
  assert.equal(await workspace.run(remove), true);
  await tick();
  assert.equal(payment.snapshot().record!.total(), first.total() - due.cents);
  assert.equal(await workspace.run(remove), false);
  member.change({ name: "María" });
  assert.equal(await workspace.run(model.approve.offer(payment.snapshot().record!)!), true);
  await tick();
  assert.equal(member.snapshot().draft?.name, "María");
  assert.equal(await member.save(), true);
  workspace.dispose();
  const reopened = collections(stores);
  const saved = await reopened.payments.records.read(first.uuid);
  assert.equal(saved.approved, true);
  assert.equal(
    saved.dues.some((d) => d.id === due.id),
    false,
  );
  assert.equal(model.approve.offer(saved), undefined);
  assert.equal((await reopened.members.records.list().page({})).rows[0].name, "María");
});
test("two independent aggregates and an optional account, a stale approval cannot commit", async () => {
  const { model, workspace, rows, ports } = await fixture();
  const member = await workspace.open(model.members, rows.member.uuid),
    account = await workspace.open(model.accounts, rows.account.uuid);
  member.change({ name: "Ana nueva" });
  account.change({ name: "Nueva cuenta" });
  await workspace.request(() => {});
  await workspace.resolve("save");
  await workspace.resolve("discard");
  assert.equal((await ports.members.get(rows.member.uuid))?.name, "Ana nueva");
  assert.equal((await ports.accounts.get(rows.account.uuid))?.name, rows.account.name);
  const payment = await workspace.open(model.payments, rows.payment.uuid);
  const other = await ports.payments.get(rows.payment.uuid);
  assert.ok(other);
  other.name = "Changed";
  await ports.payments.save(other);
  assert.equal(await workspace.run(model.approve.offer(payment.snapshot().record!)!), false);
  assert.equal(workspace.snapshot().problem?.failure.kind, "conflict");
  assert.equal((await ports.payments.get(rows.payment.uuid))?.approved, false);
  workspace.dispose();
});
test("a host can transfer approval to a server that updates the read model, without changing the screen", async () => {
  const { workspace, stores, rows, feed, ports } = await fixture();
  let sent = 0;
  const model = collections(stores, {
    client: {
      async approvePayment(input, options) {
        sent++;
        assert.equal(options.idempotencyKey, `approve-${input.id}-${input.version}`);
        const row = await ports.payments.get(input.id);
        assert.ok(row);
        row.approve();
        await ports.payments.save(row);
      },
    },
  });
  const session = await workspace.open(model.payments, rows.payment.uuid);
  const offer = model.approve.offer(session.snapshot().record!)!;
  workspace.setOnline(false);
  assert.equal(await workspace.run(offer), false);
  workspace.setOnline(true);
  assert.equal(await workspace.run(offer), true);
  await tick();
  assert.equal(sent, 1);
  assert.equal((await ports.payments.get(rows.payment.uuid))?.approved, true);
  assert.equal(session.snapshot().record?.approved, true);
  assert.equal(feed, workspace.changes);
  workspace.dispose();
});

test("a fresh installment offer clears only its own prior conflict after a new visit", async () => {
  const { model, feed, rows, ports } = await fixture();
  const account = new AbortController();
  const scope = new RecordActionScope(account.signal);
  const first = new RecordWorkspace(feed, scope);
  const paymentId = rows.payment.uuid;
  const original = await model.payments.records.read(paymentId);
  const updated = await ports.payments.get(paymentId);
  assert.ok(updated);
  updated.dues[0].label = "New terms";
  updated.dues[1].cents += 100;
  await ports.payments.save(updated);
  const stale = model.remove(original.dues[0]).offer(original)!;
  assert.equal(await first.run(stale), false);
  assert.equal(await first.run(model.remove(original.dues[1]).offer(original)!), false);
  first.dispose();
  const next = new RecordWorkspace(feed, scope);
  const fresh = await model.payments.records.read(paymentId);
  const offer = model.remove(fresh.dues[0]).offer(fresh)!;
  assert.match(offer.label, /New terms/);
  assert.notEqual(stale.confirmation, offer.confirmation);
  assert.equal(await next.run(offer), true);
  assert.deepEqual(
    next.snapshot().problems.map((problem) => problem.actionId),
    ["remove-1"],
  );
  next.dispose();
  account.abort();
});

test("a lost server answer never approves through the local repository", async () => {
  const { stores, workspace, rows, ports } = await fixture();
  let calls = 0;
  const model = collections(stores, {
    client: {
      async approvePayment() {
        calls++;
        throw new Error("lost response");
      },
    },
  });
  const payment = await workspace.open(model.payments, rows.payment.uuid);
  assert.equal(await workspace.run(model.approve.offer(payment.snapshot().record!)!), false);
  assert.equal(calls, 1);
  assert.equal((await ports.payments.get(rows.payment.uuid))?.approved, false);
  workspace.dispose();
});
