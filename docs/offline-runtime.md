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

## Offline operators and reconciliation

Use the APIs below from `@sincpro/mobile/offline` in a module that requires authentication. Standalone applications without users can continue using the ordinary unit of work.

```ts
import {
  OfflineSession,
  type Operator,
  Replica,
  prepareReplica,
} from "@sincpro/mobile/offline";

enum Permission {
  Sync = "sync",
}

declare const owner: Operator;
declare function verifyLocally(owner: Operator): Promise<{
  company: string;
  register: string;
  user: string;
  permissions: Permission[];
  expiresAt?: number;
}>;

const session = new OfflineSession(verifyLocally);
await prepareReplica();
await session.unlock(owner);
const replica = new Replica(session.require(Permission.Sync, owner), "stock");
const { cursor, conflicts } = await replica.status();
```

Provision the local account through the host. Verify identity against a device credential and return the authorized company, register, user, permissions and optional expiry in epoch milliseconds. Keep credentials out of the DTOs. Start locked on restart. Call `lock()` on logout, suspension or revocation and refresh the grant on reconnection. Every Feature must call `require` with the original owner of the work, including queued Commands. Use `authorizedUnit` for writes. Locking invalidates outstanding grants.

Use one installation per data owner unless the host enforces isolation for every business row, file and job. The operator authorizes access. Registers share movement IDs and cursors across cashiers within a single company. It does not filter raw SQL, repositories or arbitrary queue handlers.

Fetch pages outside SQLite. Pass `{after, cursor, entries: [{id, value}]}` to `replica.apply`. The first page starts at null. Each movement needs an immutable ID across downloads. Use the callback's unit for every effect. Return a conflict with a record key and reason to keep a local edit. For RemoteEntity use `reconcileDocument(unit.repository(Product), uuid, incoming)`, with null for a tombstone. Map IDs within the account before applying changes. Import only clean DTOs without pending events. Resolve the conflict through `replica.resolve(id, decide)` with the aggregate's policy. An exception keeps the conflict pending.

When enrolling an existing register, upload its existing movements through the outbox with their original IDs. Acknowledge only the version sent. Establish a consistent baseline with the server before applying deltas. Replaying a server echo under a different ID can count it twice.

## Backup and recovery

Use `saveBackup` from the same Command for a manual request and a scheduled job. Supply an authorized grant, an Expo AES key, SQLite user_version and a synchronous `belongsTo` check covering the entire database. The archive contains every table, including pending messages. Keep external attachments and credentials separate. Only use this whole-database export for a single authorized installation. Keep a protected recovery copy of the key outside that device.

A destination stages a new archive, reads it back, then publishes it atomically with its verification time. Retain the last good archive if staging fails. Compare that time with the backup interval when displaying overdue work. Snapshot creation and verification use memory proportional to the database size and hold the SQLite lock during the copy. Schedule them outside checkout.

On a clean device, authenticate the original owner and recover the key before bootstrap. Call `restoreBackup(options, archive)` before creating any tables. Recovery rejects nonempty installations, mismatched owners and schema versions. Keep the old device inactive after recovery and reconcile outstanding effects with their original IDs. A backup represents one point in time.

## Optional Python binding

Pass the generated contract and the host's asynchronous native module to `pythonGateway(runtime, contract)` from `@sincpro/mobile/python`, then pass the result to the generated `clientOf`. The [CPython entry point](../examples/python/sincpro_mobile_runtime.py) accepts a bootstrap function that migrates the application's tables and returns an RpcGateway, and a function that checks the current operator on each call. Dispatch on a serial worker. Deduplicate writes in the application using the supplied idempotency key. Cancellation stops dispatch before it starts. Reconcile a lost reply before retrying.

The npm package contains the binding, a portable C host example and the Python entry point. The host still needs native CPython binaries, a module exposing start and dispatch, and a development build. The desktop contract test invokes Python as a subprocess to exercise the gateway without a server. It does not validate a phone build.

## Safe replay and account boundaries

Keep the `OfflineSession` instance in the composition root. Configure `events.operatorSession` with that instance. For queued Commands and events that belong to an operator, declare `static readonly requiresOperator = true` and persist `owner` with company, register and user. The stored queue waits until all three match. The Feature checks the permission again. A standalone installation can set `requiresSession = false` when only the offline operator is required. Existing unscoped messages still follow their own declarations.

A stored request with an unknown outcome stays aside, including older pending requests upgraded by the migration. Reconcile its original identity against the authoritative record before deciding what to do next. A server that accepts a request twice needs a durable uniqueness check by business ID.

Ordinary logout preserves the database and pending queue. An installation reset is explicitly destructive. For a single projection use `replica.rebuild(reset)` with a callback that restores its local baseline through the supplied unit. Resolve outstanding conflicts first. That transaction clears the stream receipts and cursor. If two legacy operators have different conflict records for one movement, migration rolls back until they are reconciled. Only rebuild after preserving local edits. Keep an independent stream for each projection, using a stable name shared by all cashiers. A migration with multiple old per-operator streams merges their receipts and starts from the beginning because cursors are opaque. Reconcile stock separately if older software already applied a movement twice.

## Register example

The [POS example](../examples/pos/README.md) exercises the same checkout with TypeScript and Python. The desktop native smoke test uses a dedicated Node worker and the [CPython C API](https://docs.python.org/3.12/c-api/init_config.html). The embedded interpreter uses an isolated configuration with explicit import paths, and the worker invokes a fixed application entry point. Keep one worker for the lifetime of the process. Supply paths from the app bundle and keep the database in writable app storage. A host must validate the current operator and permissions on each request. The example only uses test identities.
