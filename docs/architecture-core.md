# Core Architecture

> The framework's center: how a document aggregate is stored, how a save records
> facts, how those facts are delivered (a persistent queue + the event handlers and use cases
> registered for them), how recurring work runs (cron), and how it all boots (AppShell →
> Orchestrator → Kernel).
> The aggregate, its checks, its hooks and its repository are specified in
> [architecture-aggregate.md](architecture-aggregate.md).

## The client, shared with the web

The process a screen runs in is `@sincpro/client-framework` (a `peerDependency`, `^1.4.0`):
the bounded contexts, their Features, ApplicationServices and event handlers, the domain
events, the stored queue that delivers them, failure kinds, the tracer and the layer loggers.
This package is the phone shell around that same process: SQLite, the stored queue's table,
cron, `AppShell`, the telemetry exporters. It does not own a second client.

- `createKernel` configures the process once (`configureObservability`): spans through
  OpenTelemetry's global tracer (this package's SQLite → OTLP queue), lines through the console
  and Loki (`mobileLogger`).
- The core's bounded context, `commonBoundedContext`, is laid out as the backend's:
  `infrastructure/dependencies.ts` (`CommonDependencies` + `registerDependencies`) and
  `infrastructure/framework.ts` (`servicesWith<CommonDependencies>()` — `Feature`,
  `ApplicationService`, `EventHandler` — and the instance). Each use case registers itself with a
  decorator for its Command (`@commonBoundedContext.feature(CommandPrintImage)`), inherits every
  dependency and takes its class's name; `services/index.ts` imports them all and exports the
  bounded context ready to execute (`package.json` lists those files in `sideEffects`).
- Events are the framework's `DomainEvent` (`static eventName`); delivery is its
  `storedQueue` over `SqliteEventStore`; who hears them is the queue's one `Subscriber`,
  composite, over the active modules' bounded contexts. An event has three kinds of consumers,
  one API: the use case of a bounded context whose input it is
  (`@xBoundedContext.feature([CommandX, EventX])`), an event handler of the bounded context
  (`@xBoundedContext.handler([EventA, EventB])`, with its dependencies and `this.boundedContext`)
  and an event handler of a `Subscriber` (`@appSubscriber.handler([...])`, with the
  subscriber's dependencies). The core's events reach the event handlers of
  `entrypoints/queue/` on `commonBoundedContext` — `OnNewAppSettings`, `OnPrintImageRequested`
  —, each translating its event into a use case's
  Command (`this.boundedContext.execute(...)`); `framework/base_module.ts` imports them and
  `package.json` lists them in `sideEffects`.
- Still not built: a `ContextStore` (MMKV) and a `Transport` over SQLite for
  `screensTransport`.

`sincpro-client check` applies to an app laid out as `domains/<context>/<layer>`, not to this shell.

---

## 1. The big picture — one stored queue, one UI signal bus

There are **two message paths**, and they do different jobs.

|              | Stored queue (domain)                                               | `UIEventBus` (UI signals)                                                                      |
| ------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Backing      | **SQLite** (`stored_events`) — survives restarts                    | In-memory (`mitt`) — ephemeral                                                                 |
| Carries      | Domain events (durable, at-least-once, in order)                    | Activity facts, device notices, `InternetIsUp/Down`, and the event name (screens reload on it) |
| Failure mode | Retried when a retry may fix it, else set aside (the failed events) | Fire-and-forget. Screen listeners debounce 300 ms. Activity does not.                          |

The stored queue is `@sincpro/client-framework`'s `storedQueue`; this package plugs its store
(`SqliteEventStore`) and its delivery (`eventDelivery`), which **emits to** and **listens
from** the `UIEventBus` (it marks the phone offline on a `NETWORK_DOWN` failure and lets what
needs a connection go on `InternetIsUp`). Business-critical data lives only in the stored
queue — never in telemetry or UI signals.

```mermaid
flowchart TB
    subgraph DATA["Data layer (infrastructure/database, domain, adapters)"]
        entity["Entity (aggregate root)<br/>record · version · @relation"]
        vo["ValueObject · DomainEvent (client-framework)<br/>JSON-serializable, UUIDv7"]
        mapped["@mapped + resolveEntity<br/>lazy FK resolution (sync, no cache)"]
        cursor["DBCursor<br/>mutex-serialized SQLite (WAL, FK on)"]
        repos["Repositories (singletons)<br/>SqliteEventStore · Settings · DatabaseTable"]
    end

    subgraph RUNTIME["Runtime layer (workers, framework)"]
        bus["storedQueue (client-framework)<br/>in order · retry · set aside"]
        qp["eventDelivery<br/>active modules · ready by the event's class"]
        cron["CronWorker + cron registry<br/>&lt;15m setInterval · ≥15m OS task"]
        orch["Orchestrator<br/>bootstrap · auth · domain enable/disable"]
        kernel["Kernel<br/>aggregates DomainModules"]
    end

    uibus[["UIEventBus (in-memory)<br/>activity · device notices · InternetIsUp/Down · event name"]]

    entity --> vo
    entity -->|reads FKs via| mapped
    mapped --> repos
    repos --> cursor
    entity -->|save stores its events through the outbox| repos
    bus -->|add / next / save| repos
    qp -->|subscriber · ready · onSettled| bus
    bus <-->|emit / gate| uibus
    cron -->|feeds connectivity| uibus
    orch --> kernel
    orch -->|reconcile| qp
    orch -->|reconcile| cron
    kernel -->|migrations · subscriberFor · crons · repos| orch
```

---

## 2. The "almost-ORM" — `DBCursor` + `@mapped`

There is **no ORM**. There's a thin, deliberate seam over `expo-sqlite`.

**`DBCursor`** (`infrastructure/database/connector.ts`) — a small object exposing
`mutateDatabase` / `getFirstAsync` / `getAllAsync` / `execAsync` (async, **serialized by an
`async-mutex`**) plus sync variants (`getFirstSync` / `getAllSync`, **not** mutex-guarded).
Every connection opens with `PRAGMA journal_mode = WAL` and `foreign_keys = ON`. Query
logging skips the queue/telemetry tables to avoid a write-amplification loop (a failing
log insert that logs an error that tries to insert again).

**`@mapped` + `resolveEntity`** (`infrastructure/database/mapped.ts`) — a property decorator
that turns a stored foreign-key column into a live entity reference:

```ts
class Ticket extends Entity {
  lineIds: string[] = [];
  @mapped(ECommonRepository.TICKET_LINE, "lineIds")
  get lines(): TicketLine[] {
    return undefined as never;
  } // body replaced by the decorator
}
```

Reading `ticket.lines` synchronously queries SQLite by `lineIds` and rehydrates the rows
into entities — **every access, no caching**.

| Decision                                       | Why                                                                                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Async path serialized by a single Mutex        | SQLite is single-writer; the mutex prevents interleaved writes/corruption across the app's concurrent flows                                                   |
| `@mapped` never caches (always re-queries)     | Always-fresh data, zero stale-cache bugs, no memory overhead — at the cost of a sync main-thread read (documented limitation: scalar/array FK only, no joins) |
| Repository facade injected lazily at bootstrap | Breaks the circular import between entities (need repos) and repos (need entities)                                                                            |
| UUID **v7** for ids                            | Minted by `@sincpro/client-framework` as 32 hex, the same key the server accepts. Time-ordered, so ordering by `id` is ordering by creation                   |

---

## 3. Entity model

An **`Entity`** is a document aggregate (`domain/entity/entity.ts`). Its state is the row.
`record(EventClass, values)` keeps a framework `DomainEvent` on the instance, with its id and
its place in the flow (`RecordedEvents`: one save, one `correlationId`). In relay mode
`DocumentRepository.save` writes the row and stores every recorded event through the outbox —
`SqliteEventStore.add`, on the same connection, inside the same transaction —, then asks
for the delivery after the commit. Bound to a run (`BIND`), the repository's events continue
that run's flow. The full sequence — checks, hooks, relations, version, explicit `publish` —
is [architecture-aggregate.md](architecture-aggregate.md).

`entity.events` resolves the ids it still names live from `stored_events` via `@mapped`.

---

## 4. Default repositories

Document aggregates go through `DocumentRepository` (`sqliteDocuments`). The queue,
settings and table introspection stay hand-written singletons over `DBCursor`. They are
not the aggregate port. `IRepository` / `IRemoteRepository` live in
`domain/repositories/repository.ts`.

| Repository                | Table           | Role                                                                                                                                        |
| ------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `SqliteEventStore`        | `stored_events` | The stored queue's `MessageStore` (`add`, `next`, `save`), and what the screens read: recent, failed (`set_aside`), retry, prune, `@mapped` |
| `SettingsRepository`      | `settings`      | Typed key/value store (`JSON.stringify` + `type` column)                                                                                    |
| `DatabaseTableRepository` | `sqlite_master` | Introspection only (list tables, dump rows)                                                                                                 |

---

## 5. Stored queue + delivery — the framework's rules, the phone's needs

**`storedQueue`** (`@sincpro/client-framework`) delivers what `SqliteEventStore` keeps, one
at a time and in the order added, to every consumer that hears it and does not have it yet —
each acknowledged apart: `common` (a bounded context's use case), `common/OnPrintImageRequested`
(one of its event handlers). A failure a retry may fix (`unavailable`, `unknown_outcome`…) is
retried after a backoff and holds the line; one that never will (`invalid`, `domain`,
`not_found`…) is set aside and never holds back the rest; after ten attempts the rest is set
aside too. Delivery is at least once.

**`eventDelivery`** (`infrastructure/events/delivery.ts`) is what the phone adds:

- **Who hears.** The orchestrator hands the queue one `Subscriber` built from the active
  modules (`listen(kernel.subscriberFor(activeDomains))`):
  `new Subscriber("mobile", { commands })` with the Commands they declared in `consumes()`, and
  each of their bounded contexts added with `addBus` — the core's first —, so an event reaches
  every consumer registered for it there: the use case whose input it is and each event handler
  (`@xBoundedContext.handler([...])`). One `Subscriber` per queue, never one per handler. When
  the active modules change, a new generation of the stored queue takes over after the retired
  one finishes the event it is delivering: one drainer at a time, for the life of the app.
  `listen` awaits nothing, so a use case the queue is running may turn a domain on.
- **When.** `ready` asks the message's **class** — an event or a Command —, with the app's
  `events.byName` over it: `requiresNetwork` waits for a connection, `requiresSession` (the
  default) for a signed-in session. It waits while the rest go on and goes as soon as what it
  needs comes back — the network (heard at once, `listenToNetworkChanges`), a login, the app in
  the foreground.
- **What follows.** client-framework's verdict, with the message's policy: sent once
  (`retries: 0`) and a failure is a failed one; what `requiresNetwork` waits while the server is
  not there, until `maxAttempts`. The phone wraps the verdict: a `NETWORK_DOWN` failure waits for
  the connection, whatever the message declared. A Command sent (`eventDelivery.publisher.send`)
  runs in the bus that consumes it (`DomainModule.consumes`), its answer kept.
- **What it tells.** `onSettled` emits the event's name on the `UIEventBus` for the screens,
  and marks the phone offline on a `NETWORK_DOWN` failure. The activity ("procesando…") is the
  process's: `start()` registers `processListeners.onStart/onCompletion/onFailure`, never the
  queue's door.
- **From outside.** `receive(message)` takes a CloudEvents 1.0 message — structured, or in
  binary mode with `ce_` headers (client-framework's `readMessage`). An event the active
  modules hear is stored with the sender's flow and trace and delivered like one published
  here; a Command runs only when a module declared it in `consumes()` — `CommandNotConsumed`
  otherwise.

```mermaid
flowchart LR
    mod["DomainModule.boundedContexts() · consumes()"] --> sub["kernel.subscriberFor(active)"]
    sub --> listen["eventDelivery.listen()"]
    store[("stored_events")] --> queue["storedQueue"]
    listen --> queue
    msg["eventDelivery.receive(message)"] -->|an event: stored| store
    msg -->|a consumed Command| sub
    queue -->|ready: class needs · online · session| queue
    queue -->|onSettled| ui["UIEventBus · offline"]
    run["processListeners"] --> activity["activity"]
```

A caller that needs the answer does not publish: it executes the use case on its bounded
context (`xBoundedContext.execute(new Command(...))`), which answers or throws.

### One fact, three shapes

A stored message is not an entity: `stored_events` is the queue's table, behind
client-framework's `MessageStore` port (`add`, `next`, `save`), so it has columns of its own and
no `DocumentRepository`. A fact goes through three shapes, each for one reader:

| Shape           | Whose                        | What it is                                                             |
| --------------- | ---------------------------- | ---------------------------------------------------------------------- |
| `DomainEvent`   | the aggregate (`record`)     | The fact, as its class: `eventName`, `label`, business fields          |
| `StoredMessage` | the queue (`storedQueue`)    | The fact in the queue: envelope (flow, cause), payload, delivery state |
| `EventRecord`   | the screens (`SearchEvents`) | A row to show: its state, attempts, failures, payload and **label**    |

The label is kept when the message is queued (`add`): the one its class gives then, and its key
as a person searches it (`label_key`: lower case, without accents). So a screen shows and
filters it in SQL even when the module that names it is no longer active; a message queued
before labels were kept is labelled by its name (`stored_events_labels`).

What the screens read of the queue is **one** use case, `CommandSearchEvents(criteria)`: a
`Page<EventRecord>` in SQL, newest first (`seq`), every field a column under the name
`EventRecord` gives it (`EVENT_COLUMNS`), a condition on `label` read on its key. The failed ones
are that read with `state = set_aside`. Retrying, resending, deleting and pruning are Commands of
their own: they change the queue.

---

## 6. Cron — the 15-minute split

**`CronWorker`** (`infrastructure/workers/CronWorker.ts`) hides a platform reality behind one
constructor (`taskName`, `job`, `intervalMin = 15`, `requiresAuth`):

- **`intervalMin < 15`** → JS `setInterval` (foreground, fires immediately + on interval).
- **`intervalMin ≥ 15`** → real OS background task via `expo-background-task` + `expo-task-manager`
  (15 min is the OS floor for background scheduling on iOS/Android).

**Background tasks are defined at load time.** When the OS wakes a closed app to run a task it
evaluates the bundle **without mounting React**: `createApp` never runs and the task is looked up
by name. So `defineAppShell(config)` (called while the bundle loads) builds the kernel with
`createKernel` and calls `defineBackgroundCrons(kernel)`, which defines one task per background
cron. Each run awaits `kernel.bootstrap()` (repositories + migrations, once per JS context) before
the job. Registering with the scheduler stays with `cron.sync`, so domain and auth gates still
decide whether the OS calls it at all. A background cron created later (outside any
`DomainModule`) is defined on `start()` with a warning: it works in foreground only.

The **`cron`** registry is a reconciler: `cron.sync(domains, auth, cronsByKey)` reconciles
the running cron set, with the same domain + auth gates, unregistering a removed worker before
calling `waitForIdle()` so no new interval starts during shutdown. Example: `CHECK_NETWORK` runs every 2.5 min (setInterval path, no auth) and
feeds the `InternetIsUp/Down` signals that the delivery and the telemetry flush read.

---

## 7. Composition & boot — AppShell → Orchestrator → Kernel

- **`DomainModule`** — a module of the app. Hooks: `repositories()`, `migrations()`,
  `boundedContexts()` (what they registered — use cases and event handlers — is what they
  hear), `consumes()` (the Commands they take from the queue, none by default — the backend's
  `@queue.consumes`), `crons()`, `persistOnReset()`. `shared` modules sort first and can't be
  disabled.
- **`BaseModule`** (`key="COMMON"`, `shared`) — always on; provides the base repositories,
  migrations, `commonBoundedContext` (its use cases, and the event handlers of
  `entrypoints/queue/` that translate the core's events into their Commands: domain activation,
  app settings, print, WebView messages — importing the module registers them), and
  `CHECK_NETWORK`. It marks `telemetry_queue` + `spans_queue` as `persistOnReset` so telemetry
  generated during logout still ships.
- **`Kernel`** — aggregates modules (shared-first), merges their hooks, and runs migrations.
  Each migration commits its SQL and its name in one transaction. A database that already
  has a name this app does not know does not open. `restartDatabase()` drops all but
  `persistOnReset` tables on logout-with-wipe. `subscriberFor(activeDomains)` builds the
  queue's one `Subscriber` from the active modules' consumed Commands and adds their bounded
  contexts to it (`addBus`).
- **`Orchestrator`** — the runtime brain: `bootstrap()`, `authenticateSession()`, runtime
  `enableDomain/disableDomain` (mutex-serialized), and an AppState watcher that hands the
  queue the active modules' `Subscriber`, drains it and reconciles cron whenever the app
  foregrounds. Enabling or disabling a domain does not await the drain: it may run inside a use
  case the queue is delivering to.

```mermaid
sequenceDiagram
    autonumber
    participant Entry as app/_layout (module scope)
    participant Def as defineAppShell
    participant Shell as AppShell (React)
    participant CA as startApp
    participant K as Kernel
    participant O as Orchestrator
    participant QP as eventDelivery
    participant CR as cron
    participant Tel as initTelemetry

    Entry->>Def: defineAppShell(config)
    Note over Def: sync — theme / branding / fonts, hold splash
    Def->>K: createKernel — new Kernel(baseModule + domains), shared-first, no IO
    Def->>Def: defineBackgroundCrons(kernel, { telemetry })
    Entry->>Shell: <AppShell shell>{router}</AppShell>
    Shell->>CA: (useEffect) shell.start() → startApp(kernel)
    CA->>O: configure(kernel) — all domains active, unauthenticated
    CA->>O: bootstrap()
    O->>K: bootstrap() → register repos → init facade → run migrations
    O->>QP: start() + listen(subscriberFor(active)) + drain — what needs no session goes
    O->>CR: sync() — start non-auth crons, e.g. CHECK_NETWORK
    O->>O: initAppStateWatcher()  (re-reconcile on foreground)
    CA->>Tel: initTelemetry(config)  (AFTER migrations — telemetry_queue exists)
    Shell-->>Entry: splash until fonts + minDuration + ready, then the host's router (or a retry screen if start failed)
    Note over O: at login → authenticateSession() → setSession(true): what needs a session goes; crons re-sync
```

**Why telemetry inits last:** migrations must have created `telemetry_queue`/`spans_queue`
first, or the first buffered span/log would fail.

---

## 8. Consolidated design rationale

| Decision                                                 | Rationale                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two paths (durable stored queue vs ephemeral UIEventBus) | Business data must survive restarts and be retried/set aside; UI signals must be cheap and disposable. Conflating them would either make UI signals expensive or make domain events lossy                                                                                     |
| Persist domain event before processing                   | Offline-first: the change survives a crash/restart and processes on recovery                                                                                                                                                                                                  |
| One composite `Subscriber`, three kinds of consumers     | The queue has one `Subscriber`, never one per handler; an event reaches the use case whose input it is and each event handler registered for it, which translates it into a Command and decides nothing — the Feature it reaches decides. Each consumer is acknowledged apart |
| Readiness declared by the event's class                  | Whether a fact may be delivered (network, session) is about the fact, not about who hears it; the queue waits for it while the rest go on                                                                                                                                     |
| Mutex-serialized DBCursor                                | One writer; prevents interleaved-write corruption across concurrent flows                                                                                                                                                                                                     |
| `@mapped` sync + no cache                                | Always-fresh reads, no stale-cache class of bugs; accepted main-thread cost for simple FK lookups                                                                                                                                                                             |
| Failure kinds decide retries                             | `failureOf` says what an error is: retryable ones wait and retry, permanent ones are set aside at once, the rest after ten attempts; a person retries a set-aside one once per failure                                                                                        |
| `persistOnReset` for telemetry tables                    | Telemetry produced during logout must still be delivered; the flush is auth-independent                                                                                                                                                                                       |
