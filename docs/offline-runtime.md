# An offline register with Commands and Features

A screen dispatches a Command. Its Feature can use a local repository or an injected generated client. ApplicationServices coordinate Features. See the [collections example](../examples/collections/model.ts) for both paths.

## A closing in one SQLite transaction

Register the entity repositories once with sqliteDocuments. For a relay repository,
include the framework event migrations during bootstrap. Inside the unit, use only
its repositories and parameterized SQL. Pass the unit down to helpers, including
nested operations. A global async cursor or another top-level transaction waits for
the lock held by the current callback. Never await either inside the callback.

```ts
import { sqliteUnitOfWork } from "@sincpro/mobile/documents";

import { Entity } from "@sincpro/mobile/domain/entity";

declare class Sale extends Entity {
  close(closingId: string): void;
}
declare class Closing extends Entity {}
declare const saleId: string;
declare const closing: Closing;

await sqliteUnitOfWork(async (unit) => {
  const sales = unit.repository(Sale);
  const sale = await sales.get(saleId);
  if (!sale) throw new Error("Unknown sale");
  sale.close(closing.uuid);
  await unit.repository(Closing).save(closing);
  await sales.save(sale);
});
```

Await each write in sequence. Keep network calls and printing outside the transaction.
The built-in outbox stores events in this transaction and schedules delivery after
commit. An aborted unit restores persistence metadata, tracked snapshots and pending
events. Business edits remain available for retry. A custom store or outbox must
support this transaction boundary before participating. See [exact amounts](sqlite-amounts.md).

## Scheduled work

Include scheduledJobsMigration in the module migrations when using scheduledJob.
Supply a scope callback returning the currently authorized company, user and device,
or undefined when unavailable. Pass the returned job to a CronWorker. At bootstrap
and foreground recovery call runOnce after restoring the session. Each invocation
checks the persisted schedule, combining missed intervals into one run.

```ts
import { BoundedContext, Command } from "@sincpro/client-framework";
import {
  CronWorker,
  scheduledJob,
  type JobScope,
} from "@sincpro/mobile/infrastructure/workers";

declare const currentScope: () => JobScope | undefined;
declare const inventoryBoundedContext: BoundedContext;
declare class SyncInventory extends Command<void> {
  constructor(key: string, scope: JobScope);
}

const sync = new CronWorker(
  "inventory",
  scheduledJob(
    {
      task: "inventory",
      intervalMs: 900000,
      leaseMs: 60000,
      scope: currentScope,
    },
    async (run) => {
      if (!(await run.current())) throw new Error("Expired job");
      await inventoryBoundedContext.execute(new SyncInventory(run.occurrence, run.scope));
    },
  ),
  15,
  { requiresAuth: true },
);
```

Use the occurrence as the stable effect key. Every attempt gets a fresh ID. A stale
attempt cannot settle a replacement. Bound each batch to the lease time and recheck
current() before each effect. A lease cannot cancel an already dispatched payment.
Consumers must deduplicate effects. jobStatus(scope, task) reports the last attempt.
Exact OS wake times and uninterrupted background execution are never assumed.
