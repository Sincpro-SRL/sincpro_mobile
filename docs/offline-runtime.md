# Composing an offline register

Use the generated contract to declare every operation the module needs at startup.
Provide only the dependencies the selected profile needs. A provider can implement
one group of operations and share a transport with another group.

| Profile       | Accepted authorities        |
| ------------- | --------------------------- |
| offline       | local                       |
| online        | remote                      |
| offline-first | local, replicated, deferred |
| hybrid        | all four                    |

A local sale is final here. A replicated sale is final here with delivery pending.
A deferred request waits for another system to accept it. A remote payment requires
the provider's confirmation. The declarations validate routing. The provider implements
persistence, delivery and conflict policy. Never infer settlement from a route or
automatically submit a lost payment response to a second engine.

```ts
import { apiOf, type Operation, type OperationTransport } from "@sincpro/client-framework";
import { operationRuntime } from "@sincpro/mobile/operations";

declare const price: Operation<{ sku: string }, string>;
declare const cash: Operation<{ sale: string }, string>;
declare const authorize: Operation<{ sale: string }, string>;
declare const catalog: OperationTransport;
declare const sales: OperationTransport;
declare const payments: OperationTransport;

const runtime = operationRuntime(
  "hybrid",
  [price, cash, authorize],
  [
    { name: "catalog", authority: "replicated", operations: [price], transport: catalog },
    { name: "register", authority: "local", operations: [cash], transport: sales },
    { name: "payments", authority: "remote", operations: [authorize], transport: payments },
  ],
);
await runtime.start();
const client = apiOf({ price, cash, authorize }, runtime.transport);
```

The host starts providers in order. Call suspend when leaving the foreground,
resume on return and stop before switching accounts. Await these transitions.
Suspension and shutdown drain calls already accepted. Configure bounded provider
timeouts. On startup failure, stop before retrying. Stop runs in reverse order and
also visits the provider whose startup failed. Inspect runtime.health() for phase,
profile, active call count and opened providers. No credentials or DTOs appear there.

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
