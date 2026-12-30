import assert from "node:assert/strict";
import test from "node:test";

import {
  jobStatus,
  type ScheduledAttempt,
  scheduledJob,
  scheduledJobsMigration,
} from "@sincpro/mobile/infrastructure/workers";

test("a new worker reclaims a stale attempt, retains the effect key and fences late completion", async () => {
  await scheduledJobsMigration.migrationFn();
  let time = 1;
  const scope = { company: "a", user: "u", device: "1" };
  const settings = {
    task: "stock",
    intervalMs: 100,
    leaseMs: 10,
    scope: () => scope,
    now: () => time,
  };
  const seen: ScheduledAttempt[] = [];
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const first = scheduledJob(settings, async (attempt) => {
    seen.push(attempt);
    started.resolve();
    await release.promise;
  });
  const retry = scheduledJob(settings, async (attempt) => {
    seen.push(attempt);
  });
  const pending = first();
  await started.promise;
  await retry();
  assert.equal(seen.length, 1);
  time += 11;
  await retry();
  assert.equal(await seen[0].current(), false);
  release.resolve();
  await assert.rejects(pending, /expired/);
  assert.equal(seen[0].occurrence, seen[1].occurrence);
  assert.notEqual(seen[0].attempt, seen[1].attempt);
  assert.equal((await jobStatus(scope, "stock"))?.state, "succeeded");
  await retry();
  assert.equal(seen.length, 2);
  time += 10000;
  await retry();
  await retry();
  assert.equal(seen.length, 3);
  assert.notEqual(seen[2].occurrence, seen[1].occurrence);
});

test("missing sessions skip work and company changes cannot settle another company's job", async () => {
  await scheduledJobsMigration.migrationFn();
  const first = { company: "a", user: "u", device: "1" };
  let active: typeof first | undefined;
  const settings = { task: "ledger", intervalMs: 100, leaseMs: 5000, scope: () => active };
  const seen: ScheduledAttempt[] = [];
  const run = scheduledJob(settings, async (attempt) => {
    seen.push(attempt);
    if (seen.length === 1) active = { ...first, company: "b" };
  });
  await run();
  assert.equal(seen.length, 0);
  active = first;
  await assert.rejects(run(), /session/);
  assert.equal((await jobStatus(first, "ledger"))?.state, "failed");
  await run();
  active = first;
  await run();
  assert.notEqual(seen[0].occurrence, seen[1].occurrence);
  assert.equal(seen[0].occurrence, seen[2].occurrence);
  assert.equal((await jobStatus(first, "ledger"))?.state, "succeeded");
});
