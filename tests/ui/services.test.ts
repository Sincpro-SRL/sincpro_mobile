import assert from "node:assert/strict";
import test from "node:test";

import {
  BoundedContext,
  changeFeed,
  Command,
  type CommandBus,
  servicesWith,
} from "@sincpro/client-framework";
import {
  ServiceQueryStatus,
  useServiceCommand,
  useServiceQuery,
} from "@sincpro/mobile/ui/services/hooks";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const { window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window,
  document: window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

function mount<T>(useValue: () => T) {
  const root = createRoot(document.createElement("div"));
  let value: T;
  function Screen() {
    value = useValue();
    return null;
  }
  return {
    get current() {
      return value;
    },
    render: () =>
      act(async () => {
        root.render(createElement(Screen));
      }),
    close: () =>
      act(async () => {
        root.unmount();
      }),
  };
}

class Read extends Command<string> {
  constructor(readonly id: string) {
    super();
  }
}

test("a mounted query follows committed SQLite changes in its own feed and record", async () => {
  const { Entity } = await import("@sincpro/mobile/domain/entity/entity");
  const { sqliteDocuments, sqliteUnitOfWork } = await import("@sincpro/mobile/documents");
  class Ticket extends Entity {
    static make() {
      return Ticket.obj<Ticket>({});
    }
    label = "first";
  }
  const feed = changeFeed();
  const model = "Ticket";
  const tickets = sqliteDocuments(Ticket, "hook_tickets", { changes: { model, feed } });
  const ticket = Ticket.make();
  await tickets.save(ticket);
  const ticketBoundedContext = new BoundedContext("tickets");
  const { Feature } = servicesWith<Record<never, never>>();
  let reads = 0;
  ticketBoundedContext.feature(Read)(
    class ReadTicket extends Feature<Read, string> {
      async execute({ id }: Read) {
        reads++;
        return (await tickets.get(id))?.label ?? "missing";
      }
    },
  );
  const view = mount(() =>
    useServiceQuery(ticketBoundedContext, new Read(ticket.uuid), {
      changes: feed,
      follows: [{ model, key: ticket.uuid }],
    }),
  );
  await view.render();
  assert.equal(view.current.response, "first");
  await view.render();
  await act(async () => {
    await tickets.save(Ticket.make());
  });
  ticket.label = "second";
  const save = (fail: boolean) =>
    sqliteUnitOfWork(async (unit) => {
      const repo = unit.repository(Ticket);
      await repo.save(ticket);
      await repo.save(ticket);
      if (fail) throw Error("rollback");
    });
  await act(async () => {
    await assert.rejects(save(true), /rollback/);
  });
  assert.equal(reads, 1);
  await act(async () => {
    await save(false);
  });
  assert.equal(reads, 2);
  assert.equal(view.current.response, "second");
  await act(async () => {
    await tickets.remove(ticket);
  });
  assert.equal(view.current.response, "missing");
  await view.close();
});

test("switching reads aborts stale work and disabled screens stop listening", async () => {
  const calls: { signal: AbortSignal; pending: PromiseWithResolvers<string> }[] = [];
  const bus = {
    execute(_command: Read, { signal }: { signal: AbortSignal }) {
      const pending = Promise.withResolvers<string>();
      calls.push({ signal, pending });
      return pending.promise;
    },
  } as unknown as CommandBus;
  let id = "1",
    enabled = true;
  const view = mount(() => useServiceQuery(bus, new Read(id), { enabled }));
  await view.render();
  id = "2";
  await view.render();
  assert.equal(calls[0].signal.aborted, true);
  await act(async () => {
    calls[1].pending.resolve("current");
    calls[0].pending.resolve("old");
  });
  assert.equal(view.current.response, "current");
  await act(async () => view.current.refetch());
  await act(async () => calls[2].pending.reject(Error("offline")));
  assert.equal(view.current.status, ServiceQueryStatus.FAILED);
  enabled = false;
  await view.render();
  assert.equal(view.current.status, ServiceQueryStatus.DISABLED);
  assert.equal(view.current.error, undefined);
  assert.equal(calls.length, 3);
  await view.close();
});

test("command gestures suppress double taps, expose failure and allow retry", async () => {
  const pending = Promise.withResolvers<string>();
  let calls = 0;
  const bus = {
    execute: () => (++calls === 1 ? pending.promise : Promise.resolve("saved")),
  } as unknown as CommandBus;
  const view = mount(() => useServiceCommand(bus, Read));
  await view.render();
  let request: Promise<string>;
  await act(async () => {
    request = view.current.execute(new Read("1"));
    await assert.rejects(view.current.execute(new Read("1")), /already running/);
  });
  assert.equal(view.current.busy, true);
  assert.equal(calls, 1);
  const failure = Error("failed");
  await act(async () => {
    pending.reject(failure);
    await assert.rejects(request, failure);
  });
  assert.equal(view.current.error, failure);
  await act(async () => view.current.reset());
  assert.equal(view.current.error, undefined);
  await act(async () => {
    await view.current.execute(new Read("1"));
  });
  assert.equal(view.current.response, "saved");
  await view.close();
});

test("an unchanged command refreshes on operator switch and clears on lock", async () => {
  const { OfflineSession } = await import("@sincpro/mobile/offline");
  let user = "ana";
  const session = new OfflineSession(async (owner) => ({ ...owner, permissions: ["read"] }));
  const owner = () => ({ user, company: "shop", register: "1" });
  await session.unlock(owner());
  let reads = 0;
  const bus = {
    execute: async () => {
      reads++;
      return user;
    },
  } as unknown as CommandBus;
  const view = mount(() => useServiceQuery(bus, new Read("same"), { session }));
  await view.render();
  assert.equal(view.current.response, "ana");
  await act(async () => session.lock());
  assert.equal(view.current.status, ServiceQueryStatus.DISABLED);
  assert.equal(view.current.response, undefined);
  user = "bob";
  await act(async () => session.unlock(owner()));
  assert.equal(view.current.response, "bob");
  assert.equal(reads, 2);
  await view.close();
});

test("a late write cannot signal success in another session or reuse its old callback", async () => {
  const { OfflineSession } = await import("@sincpro/mobile/offline");
  const session = new OfflineSession(async (owner) => ({ ...owner, permissions: ["write"] }));
  const owner = { user: "ana", company: "shop", register: "1" };
  await session.unlock(owner);
  const pending = Promise.withResolvers<string>();
  let calls = 0;
  const bus = {
    execute: () => {
      calls++;
      return pending.promise;
    },
  } as unknown as CommandBus;
  const view = mount(() => useServiceCommand(bus, Read, { session }));
  await view.render();
  const previous = view.current.execute;
  let request: Promise<string>;
  await act(async () => {
    request = previous(new Read("1"));
  });
  await act(async () => session.unlock({ ...owner, user: "bob" }));
  await act(async () => {
    pending.resolve("completed");
    await assert.rejects(request, /Session changed/);
    await assert.rejects(previous(new Read("1")), /unavailable/);
  });
  assert.equal(view.current.response, undefined);
  assert.equal(view.current.busy, false);
  assert.equal(calls, 1);
  await view.close();
});
