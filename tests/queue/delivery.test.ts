import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import type { StoredState } from "@sincpro/client-framework";
import {
  BoundedContext,
  Command,
  commandMessageOf,
  CommandNotConsumed,
  DomainEvent,
  envelopeOf,
  Feature,
  Subscriber,
} from "@sincpro/client-framework";

import type { PrinterAdapter } from "../../sincpro_mobile/adapters/Printer.adapter.ts";
import { eventStore } from "../../sincpro_mobile/adapters/repositories/sqlite_event_store.ts";
import { InternetIsDownEvent } from "../../sincpro_mobile/domain/connectivity/events.ts";
import { newEvent } from "../../sincpro_mobile/domain/events/delivery.ts";
import type { EventRecord } from "../../sincpro_mobile/domain/events/index.ts";
import type { Notice, Notifier } from "../../sincpro_mobile/domain/notifier.ts";
import { PrintImageRequestedEvent } from "../../sincpro_mobile/domain/print/events.ts";
import MIGRATIONS from "../../sincpro_mobile/entrypoints/db/migrations.ts";
import { OnPrintImageRequested } from "../../sincpro_mobile/entrypoints/queue/print_image.handler.ts";
import {
  DomainNetworkError,
  DomainValidationError,
  InvalidOperationResponse,
  PrinterNotSelected,
  PrinterUnavailable,
  RepeatableFailure,
} from "../../sincpro_mobile/exceptions.ts";
import { DomainModule } from "../../sincpro_mobile/framework/domain_module.ts";
import { Kernel } from "../../sincpro_mobile/framework/kernel.ts";
import { eventDelivery } from "../../sincpro_mobile/infrastructure/events/delivery.ts";
import { eventOutbox } from "../../sincpro_mobile/infrastructure/events/outbox.ts";
import { storedMessageOf } from "../../sincpro_mobile/infrastructure/events/stored.ts";
import {
  ACTIVITY_EVENT,
  type ActivityFact,
} from "../../sincpro_mobile/infrastructure/ui/activity.ts";
import { UIEventBus } from "../../sincpro_mobile/infrastructure/ui/UIEventBus.ts";
import { PRINT_FAILURE_ACTIONS } from "../../sincpro_mobile/services/printer/common.ts";
import {
  CommandPrintImage,
  PrintImage,
} from "../../sincpro_mobile/services/printer/print_jobs/print_image.feature.ts";

/** The stored messages in `state`, newest first: what the event screens read of it. */
async function inState(state: StoredState): Promise<EventRecord[]> {
  const page = await eventStore.search({
    selection: { field: "state", operator: "=", value: state },
    pagination: { limit: 500 },
  });
  return page.rows;
}

const heard: string[] = [];
const failures: unknown[] = [];

class SessionEvent extends DomainEvent {
  static readonly eventName = "test.session.v1.needed";
  value = "";
}

class OfflineEvent extends DomainEvent {
  static readonly eventName = "test.offline.v1.fine";
  static readonly requiresSession = false;
  value = "";
}

class NetworkEvent extends DomainEvent {
  static readonly eventName = "test.network.v1.needed";
  static readonly requiresNetwork = true;
  static readonly requiresSession = false;
  value = "";
}

/** Records what it heard, failing first when told to. */
function hear(event: DomainEvent & { value: string }): void {
  const failure = failures.shift();
  if (failure !== undefined) throw failure;
  heard.push(`${event.name}:${event.value}`);
}

class HearSession extends Feature<SessionEvent, void> {
  execute(event: SessionEvent): void {
    hear(event);
  }
}

class HearOffline extends Feature<OfflineEvent, void> {
  execute(event: OfflineEvent): void {
    hear(event);
  }
}

class HearNetwork extends Feature<NetworkEvent, void> {
  execute(event: NetworkEvent): void {
    hear(event);
  }
}

const testsBoundedContext = new BoundedContext("tests");
testsBoundedContext.feature(SessionEvent)(HearSession);
testsBoundedContext.feature(OfflineEvent)(HearOffline);
testsBoundedContext.feature(NetworkEvent)(HearNetwork);

const publish = async (event: DomainEvent) => {
  await eventDelivery.publisher.publish(event);
  await eventDelivery.drain();
};

const stateOf = async (value: string) =>
  (await eventStore.search({ pagination: { limit: 50 } })).rows.find(
    (record) => (record.payload as { value?: string }).value === value,
  )?.state;

beforeEach(async () => {
  await MIGRATIONS.find((one) => one.name === "stored_events")!.migrationFn();
  await eventDelivery.drain();
  await eventStore.clear();
  heard.length = 0;
  failures.length = 0;
  eventDelivery.configure();
  eventDelivery.listen(new Subscriber(testsBoundedContext));
  eventDelivery.setOnline(true);
  eventDelivery.setSession(true);
});

test("an event waits for what its class needs, while the rest go on", async () => {
  eventDelivery.setSession(false);
  eventDelivery.setOnline(false);
  await publish(newEvent(SessionEvent, { value: "s" }));
  await publish(newEvent(NetworkEvent, { value: "n" }));
  await publish(newEvent(OfflineEvent, { value: "o" }));
  assert.deepEqual(heard, ["test.offline.v1.fine:o"]);
  assert.equal(await stateOf("s"), "pending");
  assert.equal(await stateOf("n"), "pending");

  eventDelivery.setOnline(true);
  await eventDelivery.drain();
  assert.deepEqual(heard, ["test.offline.v1.fine:o", "test.network.v1.needed:n"]);

  eventDelivery.setSession(true);
  await eventDelivery.drain();
  assert.deepEqual(heard.at(-1), "test.session.v1.needed:s");
  assert.equal(await stateOf("s"), "delivered");
});

test("sent once: a failure is a failed one and never holds the line; the app gives retries by name", async () => {
  failures.push(new RepeatableFailure("odoo is restarting"));
  await publish(newEvent(OfflineEvent, { value: "first" }));
  await publish(newEvent(OfflineEvent, { value: "second" }));
  assert.equal(await stateOf("first"), "set_aside", "sent once, a failure is a failed one");
  assert.deepEqual(heard, ["test.offline.v1.fine:second"], "it never holds the line");

  eventDelivery.configure({
    byName: { [OfflineEvent.eventName]: { retries: 1 } },
    backoff: { first: 1 },
  });
  failures.push(new RepeatableFailure("odoo is restarting"));
  await publish(newEvent(OfflineEvent, { value: "retried" }));
  assert.equal(await stateOf("retried"), "pending", "it has a retry: sent again");
  // An unavailable server asks for a second at least.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await eventDelivery.drain();
  assert.equal(await stateOf("retried"), "delivered");

  failures.push(new DomainValidationError("no customer"));
  await publish(newEvent(OfflineEvent, { value: "refused" }));
  await publish(newEvent(OfflineEvent, { value: "after" }));
  assert.equal(await stateOf("refused"), "set_aside");
  assert.equal(await stateOf("after"), "delivered", "a refusal never holds back the rest");
  const [failed] = await inState("set_aside");
  assert.equal(failed?.failures[0]?.kind, "invalid");
  assert.equal(failed?.error, "no customer");
});

test("a failure that means no connection marks the phone offline until it comes back", async () => {
  const told: string[] = [];
  const off = UIEventBus.on(InternetIsDownEvent.eventName, () => told.push("down"), {
    debounce: false,
  });
  failures.push(new DomainNetworkError("fetch failed"));
  await publish(newEvent(OfflineEvent, { value: "net" }));
  off();
  assert.equal(eventDelivery.isOnline(), false);
  assert.deepEqual(told, ["down"]);
  assert.equal(
    await stateOf("net"),
    "pending",
    "a dropped connection waits for it, never fails",
  );
  await publish(newEvent(NetworkEvent, { value: "later" }));
  assert.equal(await stateOf("later"), "pending");
  eventDelivery.setOnline(true);
  await eventDelivery.drain();
  assert.equal(await stateOf("net"), "delivered", "back online, it goes");
  assert.equal(await stateOf("later"), "delivered");
});

class OrderPaid extends DomainEvent {
  static readonly eventName = "sales.order.v1.paid";
  static readonly requiresSession = false;
  order = "";
}

class CommandRegisterPayment extends Command<string> {
  constructor(readonly order: string) {
    super();
  }
}

/** One use case, two inputs: a screen executes the Command, the queue delivers the event. */
class RegisterPayment extends Feature<CommandRegisterPayment | OrderPaid, string> {
  execute(input: CommandRegisterPayment | OrderPaid): string {
    heard.push(`payment:${input.order}`);
    return `paid:${input.order}`;
  }
}

const salesBoundedContext = new BoundedContext("sales");
salesBoundedContext.feature([CommandRegisterPayment, OrderPaid])(RegisterPayment);

class SalesModule extends DomainModule {
  readonly key = "SALES";
  readonly name = "Sales";
  override boundedContexts() {
    return [salesBoundedContext];
  }
  override consumes() {
    return [CommandRegisterPayment];
  }
}

test("the queue hands an event to the bounded contexts of the active modules only", async () => {
  const kernel = new Kernel([new SalesModule()]);
  eventDelivery.listen(kernel.subscriberFor(new Set()));
  await publish(newEvent(OrderPaid, { order: "o-1" }));
  assert.deepEqual(heard, [], "an inactive domain hears nothing");

  eventDelivery.listen(kernel.subscriberFor(new Set(["SALES"])));
  await publish(newEvent(OrderPaid, { order: "o-2" }));
  assert.deepEqual(heard, ["payment:o-2"]);
  const [delivered] = await inState("delivered");
  assert.equal(delivered?.name, "sales.order.v1.paid");
});

test("a use case registered for a Command and an event answers both", async () => {
  eventDelivery.listen(new Subscriber(salesBoundedContext));
  assert.equal(
    await salesBoundedContext.execute(new CommandRegisterPayment("o-3")),
    "paid:o-3",
  );
  await publish(newEvent(OrderPaid, { order: "o-4" }));
  assert.deepEqual(heard, ["payment:o-3", "payment:o-4"]);
});

test("a Command sent through the queue runs in the bus that consumes it, its answer kept", async () => {
  const kernel = new Kernel([new SalesModule()]);
  eventDelivery.listen(kernel.subscriberFor(new Set(["SALES"])));
  const envelope = await eventDelivery.publisher.send(new CommandRegisterPayment("o-9"));
  await eventDelivery.drain();
  const [sent] = await eventStore.byIds([envelope.id]);
  assert.deepEqual(
    [sent?.kind, sent?.name, sent?.state, sent?.answer],
    ["command", "sales.CommandRegisterPayment", "delivered", "paid:o-9"],
  );
  assert.deepEqual(heard, ["payment:o-9"]);
});

test("a message from outside: an event is stored in its flow, a Command runs only when consumed", async () => {
  const kernel = new Kernel([new SalesModule()]);
  eventDelivery.listen(kernel.subscriberFor(new Set(["SALES"])));
  const answered = await eventDelivery.receive({
    headers: {
      ce_id: "0193a000000070008000000000000001",
      ce_type: "sales.order.v1.paid",
      ce_correlationid: "0193a000000070008000000000000000",
    },
    body: JSON.stringify({ name: "sales.order.v1.paid", order: "o-5" }),
  });
  assert.deepEqual(answered, [], "an event is stored, then delivered");
  await eventDelivery.drain();
  assert.deepEqual(heard, ["payment:o-5"]);
  const [stored] = await inState("delivered");
  assert.equal(stored?.correlationId, "0193a000000070008000000000000000");

  const [ran] = await eventDelivery.receive(
    commandMessageOf(new CommandRegisterPayment("o-6")),
  );
  assert.deepEqual(ran, { boundedContext: "sales", answer: "paid:o-6" });

  eventDelivery.listen(new Subscriber(salesBoundedContext));
  await assert.rejects(
    eventDelivery.receive(commandMessageOf(new CommandRegisterPayment("o-7"))),
    CommandNotConsumed,
  );
});

test("a use case the queue runs may change who hears; the next event goes to the new one, once", async () => {
  class TurnSalesOn extends DomainEvent {
    static readonly eventName = "test.domain.v1.sales_on";
    static readonly requiresSession = false;
  }
  class SwitchToSales extends Feature<TurnSalesOn, void> {
    execute(): void {
      heard.push("switch");
      eventDelivery.listen(new Subscriber(salesBoundedContext));
    }
  }
  const switchBoundedContext = new BoundedContext("switch");
  switchBoundedContext.feature(TurnSalesOn)(SwitchToSales);
  eventDelivery.listen(new Subscriber(switchBoundedContext));

  await eventDelivery.publisher.publish(new TurnSalesOn());
  await eventDelivery.publisher.publish(newEvent(OrderPaid, { order: "o-8" }));
  await eventDelivery.drain();
  await eventDelivery.drain();
  assert.deepEqual(heard, ["switch", "payment:o-8"]);
  assert.equal((await inState("pending")).length, 0);
});

test("the activity of a delivery is told by the process, from its use case's run", async () => {
  eventDelivery.start();
  const facts: ActivityFact[] = [];
  const off = UIEventBus.on(ACTIVITY_EVENT, (fact: ActivityFact) => facts.push(fact), {
    debounce: false,
  });
  failures.push(new DomainValidationError("no"));
  await publish(newEvent(OfflineEvent, { value: "a" }));
  await publish(newEvent(OfflineEvent, { value: "b" }));
  off();
  const statuses = facts
    .filter((fact) => fact.name === "test.offline.v1.fine")
    .map((fact) => fact.status);
  assert.deepEqual(statuses, ["running", "failed", "running", "succeeded"]);
});

test("a repository's outbox keeps the message in its transaction, delivered after", async () => {
  const outbox = eventOutbox();
  const event = newEvent(OfflineEvent, { value: "outbox" });
  await outbox.save(storedMessageOf("event", event, envelopeOf(event)));
  assert.equal(await stateOf("outbox"), "pending");
  outbox.schedule();
  await eventDelivery.drain();
  assert.equal(await stateOf("outbox"), "delivered");
  assert.deepEqual(heard, ["test.offline.v1.fine:outbox"]);
});

/** The print use case over a printer and a notifier of the test's. */
function printing(outcome: () => Promise<void>) {
  const notices: Notice[] = [];
  const notifier: Notifier = { notify: (notice) => void notices.push(notice) };
  const printer = { printImage: outcome } as unknown as PrinterAdapter;
  const printBoundedContext = new BoundedContext<{
    printer: PrinterAdapter;
    notifier: Notifier;
  }>("print");
  printBoundedContext.addDependency("printer", printer);
  printBoundedContext.addDependency("notifier", notifier);
  printBoundedContext.feature(CommandPrintImage)(PrintImage);
  // The core's handler of the event, on this bounded context: it executes CommandPrintImage here.
  printBoundedContext.handler([PrintImageRequestedEvent])(OnPrintImageRequested);
  eventDelivery.listen(new Subscriber(printBoundedContext));
  return { notices, printBoundedContext };
}

const printRequest = (imageBase64: string) =>
  newEvent(PrintImageRequestedEvent, { imageBase64, title: "Ticket 7", jobId: "" });

test("a print whose printer is off is a failed one at once, never sent again on its own, keyed by its message", async () => {
  const { notices } = printing(() => Promise.reject(new PrinterUnavailable("no answer")));
  const envelope = await eventDelivery.publisher.publish(printRequest("abc"));
  await eventDelivery.drain();
  const [failed] = await inState("set_aside");
  assert.equal(failed?.failures[0]?.kind, "unavailable");
  assert.equal(failed?.attempts, 1);
  assert.deepEqual(
    notices.map((notice) => notice.name),
    ["printer.printing", "printer.print_failed"],
  );
  assert.equal(notices[0]?.key, `print:${envelope.id}`, "the request's id keys its notice");
  assert.deepEqual(notices[1]?.actions, PRINT_FAILURE_ACTIONS);
});

test("two prints with the printer off are two failed ones at once, the screens told, the line not held", async () => {
  printing(() => Promise.reject(new PrinterUnavailable("printer off")));
  const told: string[] = [];
  const stop = UIEventBus.on(
    PrintImageRequestedEvent.eventName,
    (stored) => told.push((stored as { state: string }).state),
    { debounce: false },
  );
  try {
    await publish(printRequest("first"));
    await publish(printRequest("second"));
  } finally {
    stop();
  }
  const failed = await inState("set_aside");
  assert.deepEqual(
    failed.map((one) => [one.failures[0]?.kind, one.attempts]),
    [
      ["unavailable", 1],
      ["unavailable", 1],
    ],
    "both prints are failed ones, none waits to be retried",
  );
  assert.deepEqual(await inState("pending"), []);
  assert.deepEqual(told, ["set_aside", "set_aside"]);
});

test("a print without its image is invalid and set aside; without a printer, domain", async () => {
  printing(() => Promise.reject(new PrinterNotSelected("none")));
  await publish(printRequest(""));
  await publish(printRequest("abc"));
  const kinds = (await inState("set_aside")).map((failed) => failed.failures[0]?.kind).sort();
  assert.deepEqual(kinds, ["domain", "invalid"]);
});

test("a print from a screen answers once printed, its notice its own", async () => {
  const { notices, printBoundedContext } = printing(() => Promise.resolve());
  await printBoundedContext.execute(new CommandPrintImage("abc", "Ticket 8"));
  assert.deepEqual(
    notices.map((notice) => `${notice.name}:${notice.message}`),
    ["printer.printing:Ticket 8", "printer.printed:Ticket 8"],
  );
  assert.match(notices[0]?.key ?? "", /^print:[0-9a-f]{32}$/);
});

test("the core's use cases are registered by their decorators, for their Command and event", async () => {
  const { baseModule } = await import("../../sincpro_mobile/framework/base_module.ts");
  const { commonBoundedContext, CommandPrintImage: CorePrintCommand } =
    await import("../../sincpro_mobile/services/index.ts");
  const subscriber = new Kernel([baseModule]).subscriberFor(new Set(["COMMON"]));
  for (const name of ["common.print.v1.image_requested", "common.settings.added"]) {
    assert.ok(subscriber.eventTypeOf(name), `${name} is heard by the core`);
  }
  assert.ok(commonBoundedContext.handlerOf(CorePrintCommand));
});

test("the network cron is an entrypoint: each tick executes the core's use case", async () => {
  const { commonBoundedContext } = await import("../../sincpro_mobile/services/index.ts");
  const network = commonBoundedContext.deps.network;
  const { default: cron } =
    await import("../../sincpro_mobile/entrypoints/cron/checkNetworkStatus.cron.ts");
  let checks = 0;
  const fake = Object.assign(Object.create(network), {
    read: async () => {
      checks++;
      return {
        status: { isConnected: true, isInternetReachable: true, type: "WIFI" },
        changed: false,
      };
    },
  });
  commonBoundedContext.addDependency("network", fake, { replaces: network });
  try {
    assert.equal(await cron.runOnce(), true);
    assert.equal(checks, 1);
  } finally {
    commonBoundedContext.addDependency("network", network, { replaces: fake });
  }
});

test("a record follows its own SQLite message across remount and reconnection", async () => {
  const { storedRecordDelivery } =
    await import("@sincpro/mobile/entrypoints/ui/record_delivery");
  eventDelivery.setOnline(false);
  const event = newEvent(NetworkEvent, { value: "receipt" }),
    envelope = envelopeOf(event);
  await eventStore.add(storedMessageOf("event", event, envelope));
  const first = storedRecordDelivery(NetworkEvent.eventName);
  await first.track(envelope.id);
  assert.equal(first.snapshot().status, "pending");
  first.dispose();
  const restored = storedRecordDelivery(NetworkEvent.eventName);
  await restored.track(envelope.id);
  assert.equal(restored.snapshot().status, "pending");
  eventDelivery.setOnline(true);
  await eventDelivery.drain();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restored.snapshot().status, "delivered");
  assert.equal(restored.snapshot().id, envelope.id);
  assert.deepEqual(heard, ["test.network.v1.needed:receipt"]);
  restored.dispose();
});

test("a rejected receipt is distinguishable from a conflict or a missing message", async () => {
  const { storedRecordDelivery } =
    await import("@sincpro/mobile/entrypoints/ui/record_delivery");
  const { StaleAggregate } = await import("@sincpro/mobile/exceptions");
  const receipt = storedRecordDelivery(NetworkEvent.eventName);
  for (const [failure, expected] of [
    [new DomainValidationError("invalid"), "rejected"],
    [new StaleAggregate("old"), "conflict"],
  ] as const) {
    failures.push(failure);
    const event = newEvent(NetworkEvent, { value: expected }),
      envelope = envelopeOf(event);
    await eventStore.add(storedMessageOf("event", event, envelope));
    await eventDelivery.drain();
    await receipt.track(envelope.id);
    assert.equal(receipt.snapshot().status, expected);
  }
  await receipt.track("absent");
  assert.equal(receipt.snapshot().status, "unknown");
  receipt.dispose();
});

test("a retry while offline resets only its own mounted receipt until delivery", async () => {
  const { storedRecordDelivery } =
    await import("@sincpro/mobile/entrypoints/ui/record_delivery");
  const rejected = storedRecordDelivery(NetworkEvent.eventName);
  const event = newEvent(NetworkEvent, { value: "retry-me" }),
    envelope = envelopeOf(event);
  failures.push(new DomainValidationError("invalid"));
  await eventStore.add(storedMessageOf("event", event, envelope));
  await eventDelivery.drain();
  await rejected.track(envelope.id);
  assert.equal(rejected.snapshot().status, "rejected");
  eventDelivery.setOnline(false);
  assert.equal(await eventStore.retry([envelope.id]), 1);
  assert.equal(rejected.snapshot().status, "pending");
  eventDelivery.setOnline(true);
  await eventDelivery.drain();
  await new Promise((r) => setImmediate(r));
  assert.equal(rejected.snapshot().status, "delivered");
  rejected.dispose();
});

test("a failing receipt observer cannot interrupt retry or skip other observers", async () => {
  const ids: string[] = [];
  for (const value of ["one", "two"]) {
    const event = newEvent(NetworkEvent, { value }),
      envelope = envelopeOf(event);
    ids.push(envelope.id);
    failures.push(new DomainValidationError("invalid"));
    await eventStore.add(storedMessageOf("event", event, envelope));
  }
  await eventDelivery.drain();
  const seen: string[] = [];
  const first = eventStore.onRetry(() => {
    throw new Error("broken observer");
  });
  const second = eventStore.onRetry((id) => seen.push(id));
  try {
    assert.equal(await eventStore.retry(ids), 2);
    assert.deepEqual(new Set(seen), new Set(ids));
    assert.equal(await eventStore.retry(ids), 0);
    assert.equal(seen.length, 2);
    await eventDelivery.drain();
    assert.equal((await inState("delivered")).length, 2);
  } finally {
    first();
    second();
  }
});

test("a broken mounted receipt cannot prevent network detection or another receipt from updating", async () => {
  const { storedRecordDelivery } =
    await import("@sincpro/mobile/entrypoints/ui/record_delivery");
  const event = newEvent(NetworkEvent, { value: "no-internet" }),
    envelope = envelopeOf(event);
  const first = storedRecordDelivery(NetworkEvent.eventName),
    second = storedRecordDelivery(NetworkEvent.eventName);
  await first.track(envelope.id);
  await second.track(envelope.id);
  const off = first.subscribe(() => {
    throw new Error("observer failed");
  });
  try {
    failures.push(new DomainNetworkError("fetch failed"));
    await eventStore.add(storedMessageOf("event", event, envelope));
    await eventDelivery.drain();
    assert.equal(eventDelivery.isOnline(), false);
    assert.equal(second.snapshot().status, "pending");
  } finally {
    off();
    first.dispose();
    second.dispose();
    eventDelivery.setOnline(true);
    await eventDelivery.drain();
  }
});

test("a connectivity signal without an envelope does not settle an unrelated receipt", async () => {
  const { storedRecordDelivery } =
    await import("@sincpro/mobile/entrypoints/ui/record_delivery");
  const receipt = storedRecordDelivery(InternetIsDownEvent.eventName);
  await receipt.track("not-yet-stored");
  try {
    UIEventBus.emit(InternetIsDownEvent.eventName);
    assert.equal(receipt.snapshot().status, "unknown");
  } finally {
    receipt.dispose();
  }
});

test("a queued write with an unreadable answer waits for reconciliation instead of replaying", async () => {
  const { storedRecordDelivery } =
    await import("@sincpro/mobile/entrypoints/ui/record_delivery");
  const committed: string[] = [];
  const client = {
    async confirm(
      { order }: { order: string },
      { idempotencyKey }: { idempotencyKey?: string | null },
    ): Promise<string> {
      assert.ok(idempotencyKey);
      committed.push(order);
      throw new InvalidOperationResponse(
        "shipping.CommandConfirmShipment",
        true,
        new Error("unreadable result"),
      );
    },
  };
  const shippingBoundedContext = new BoundedContext("shipping");
  class CommandConfirmShipment extends Command<string> {
    static readonly requiresNetwork = true;
    static readonly retries = 3;
    constructor(readonly order: string) {
      super();
    }
  }
  shippingBoundedContext.feature(CommandConfirmShipment)(
    class ConfirmShipment extends Feature<CommandConfirmShipment, string> {
      execute(command: CommandConfirmShipment) {
        return client.confirm(
          { order: command.order },
          { idempotencyKey: this.execution.causationId },
        );
      }
    },
  );
  class ShippingModule extends DomainModule {
    readonly key = "SHIPPING";
    readonly name = "Shipping";
    override boundedContexts() {
      return [shippingBoundedContext];
    }
    override consumes() {
      return [CommandConfirmShipment];
    }
  }
  const kernel = new Kernel([new ShippingModule()]);
  eventDelivery.listen(kernel.subscriberFor(new Set(["SHIPPING"])));
  const envelope = await eventDelivery.publisher.send(new CommandConfirmShipment("order-7"));
  await eventDelivery.drain();
  const [message] = await eventStore.byIds([envelope.id]);
  assert.equal(message.state, "set_aside");
  assert.equal(message.failures[0].kind, "unknown_outcome");
  assert.equal(message.failures[0].reason, "INVALID_OPERATION_RESPONSE");
  const receipt = storedRecordDelivery(message.name);
  await receipt.track(envelope.id);
  assert.equal(receipt.snapshot().status, "unknown");
  receipt.dispose();
  eventDelivery.setOnline(false);
  eventDelivery.setOnline(true);
  await eventDelivery.drain();
  assert.deepEqual(committed, ["order-7"]);
});

test("an unknown outcome without a provider-specific reason is held through reconnect and manual retry", async () => {
  class LostAnswer extends Error {
    static readonly failureKind = "unknown_outcome";
  }
  failures.push(new LostAnswer("reply lost"));
  await publish(newEvent(NetworkEvent, { value: "charge" }));
  const [held] = await inState("set_aside");
  assert.equal(held.failures[0].kind, "unknown_outcome");
  assert.equal(await eventStore.retry([held.id]), 0);
  eventDelivery.setOnline(false);
  eventDelivery.setOnline(true);
  await eventDelivery.drain();
  assert.deepEqual(heard, []);
});

test("operator-bound events wait for their original company, register and user", async () => {
  const { OfflineSession } = await import("@sincpro/mobile/offline");
  const owner = { company: "shop", register: "front", user: "ana" };
  const session = new OfflineSession(async (identity) => ({
    ...identity,
    permissions: ["sell"],
  }));
  class PendingSale extends DomainEvent {
    static readonly eventName = "checkout.sale.v1.pending";
    static readonly requiresOperator = true;
    static readonly requiresSession = false;
    owner = owner;
    value = "sale";
  }
  const salesBoundedContext = new BoundedContext("sales");
  salesBoundedContext.feature(PendingSale)(
    class Submit extends Feature<PendingSale, void> {
      execute(event: PendingSale) {
        session.require("sell", event.owner);
        hear(event);
      }
    },
  );
  eventDelivery.configure({ operatorSession: session });
  eventDelivery.listen(new Subscriber(salesBoundedContext));
  await publish(new PendingSale());
  for (const different of [{ company: "other" }, { user: "bob" }, { register: "back" }]) {
    await session.unlock({ ...owner, ...different });
    await eventDelivery.drain();
    assert.equal(await stateOf("sale"), "pending");
  }
  await session.unlock(owner);
  await eventDelivery.drain();
  assert.equal(await stateOf("sale"), "delivered");
  assert.deepEqual(heard, ["checkout.sale.v1.pending:sale"]);
  eventDelivery.configure();
});
