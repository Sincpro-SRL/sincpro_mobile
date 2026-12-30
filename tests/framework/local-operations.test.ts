import assert from "node:assert/strict";
import test from "node:test";

import {
  apiOf,
  BoundedContext,
  type Change,
  changeFeed,
  Command,
  failureOf,
  operation,
  OperationNotPublished,
  type OperationTransport,
  servicesWith,
} from "@sincpro/client-framework";
import {
  composeOperations,
  emptyCommandResponse,
  localOperation,
  localOperations,
  routeOperations,
  withResponseDecoder,
} from "@sincpro/mobile/operations";

const edit = operation<{ id: number; name: string }, string>({
  identity: "people.Edit",
  query: false,
  role: "edit",
  entities: ["people.Person"],
  targets: { "people.Person": "id" },
});
const get = operation<{ id: number }, string>({
  identity: "people.Get",
  query: true,
  role: "get",
  entities: ["people.Person"],
  targets: {},
});
test("one client, local reads and explicitly routed writes, without retry on another backend", async () => {
  const feed = changeFeed(),
    changes: Change[] = [];
  feed.follow((c) => changes.push(c));
  const seen: string[] = [];
  const local = localOperations(
    [
      localOperation(get, async (i) => "local " + i.id),
      localOperation(edit, async (i) => {
        seen.push("local");
        return i.name;
      }),
    ],
    feed,
  );
  const server = localOperations([
    localOperation(edit, async (i, o) => {
      seen.push(o.idempotencyKey!);
      throw new Error(i.name);
    }),
  ]);
  const api = apiOf({ people: { get, edit } }, routeOperations(local, server, [edit]));
  assert.equal(await api.people.get({ id: 0 }), "local 0");
  assert.deepEqual(changes, []);
  await assert.rejects(
    api.people.edit({ id: 0, name: "refused" }, { idempotencyKey: "gesture" }),
    /refused/,
  );
  assert.deepEqual(seen, ["gesture"]);
  assert.deepEqual(changes, []);
  assert.equal(await apiOf({ edit }, local).edit({ id: 0, name: "OK" }), "OK");
  assert.deepEqual(changes, [
    {
      operation: "people.Edit",
      entities: ["people.Person"],
      keys: { "people.Person": ["0"] },
    },
  ]);
  await assert.rejects(apiOf({ get }, server).get({ id: 1 }), OperationNotPublished);
  await assert.rejects(
    apiOf({ edit }, local).edit({ id: 0, name: "x" }, { signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  assert.deepEqual(seen, ["gesture", "local"]);
});

test("the very same operation can run on the published REST adapter including its gesture key", async () => {
  const { restOperations, restTransport } = await import("@sincpro/client-framework");
  const contract = {
    edit: operation<{ id: number; name: string }, string>({
      ...edit,
      rest: { method: "POST", path: "/people/{id}" },
    }),
  };
  const changes = changeFeed(),
    observed: Change[] = [];
  changes.follow((change) => observed.push(change));
  const local = localOperations([localOperation(contract.edit, ({ name }) => name)], changes);
  const remote = restOperations(
    restTransport({
      base: "https://example.invalid",
      fetch: async (url, init) => {
        assert.equal(String(url), "https://example.invalid/people/7");
        assert.equal(new Headers(init?.headers).get("Idempotency-Key"), "gesture-7");
        const body = JSON.parse(String(init?.body));
        assert.equal(body.id, 7);
        return Response.json(body.name);
      },
    }),
    { changes },
  );
  const input = { id: 7, name: "María" };
  for (const transport of [local, routeOperations(local, remote, [contract.edit])]) {
    assert.equal(
      await apiOf(contract, transport).edit(input, { idempotencyKey: "gesture-7" }),
      "María",
    );
  }
  assert.equal(observed.length, 2);
  assert.deepEqual(observed[0], observed[1]);
});

for (const mode of ["local", "routed"] as const) {
  test(`a directly injected ${mode} transport propagates the execution and the caller's headers`, async () => {
    interface Dependencies {
      operations: OperationTransport;
    }
    const { Feature } = servicesWith<Dependencies>();
    const peopleBoundedContext = new BoundedContext<Dependencies>("people");
    const controller = new AbortController();
    const local = localOperations([
      localOperation(get, (input, options) => {
        assert.equal(options.signal, controller.signal);
        assert.equal(options.headers?.["X-Test"], "mobile");
        assert.equal(
          JSON.parse(options.headers?.["sincpro-context"] ?? "{}").timezone,
          "America/La_Paz",
        );
        return String(input.id);
      }),
    ]);
    peopleBoundedContext.addDependency(
      "operations",
      mode === "local" ? local : routeOperations(localOperations([]), local, [get]),
    );
    class QueryGet extends Command<string> {}
    peopleBoundedContext.feature(QueryGet)(
      class GetPerson extends Feature<QueryGet, string> {
        execute() {
          return apiOf({ get }, this.operations).get(
            { id: 0 },
            { headers: { "X-Test": "mobile" } },
          );
        }
      },
    );
    assert.equal(
      await peopleBoundedContext
        .scoped({ timezone: "America/La_Paz" })
        .execute(new QueryGet(), { signal: controller.signal }),
      "0",
    );
  });
}

test("an adapter that ignores cancellation cannot return an obsolete query, committed writes are still announced", async () => {
  const changes = changeFeed();
  const observed: Change[] = [];
  changes.follow((change) => observed.push(change));
  const controller = new AbortController();
  const pending = Promise.withResolvers<string>();
  const transport = localOperations(
    [localOperation(get, () => pending.promise), localOperation(edit, () => pending.promise)],
    changes,
  );
  const api = apiOf({ get, edit }, transport);
  const reading = api.get({ id: 7 }, { signal: controller.signal });
  const writing = api.edit({ id: 7, name: "new" }, { signal: controller.signal });
  controller.abort();
  pending.resolve("new");
  await assert.rejects(reading, { name: "AbortError" });
  assert.equal(await writing, "new");
  assert.equal(observed.length, 1);
});

test("an identity collision cannot turn a query into a write", async () => {
  let writes = 0;
  const local = localOperations([
    localOperation(edit, () => {
      writes++;
      return "written";
    }),
  ]);
  const collision = operation<{ id: number }, string>({ ...get, identity: edit.identity });
  await assert.rejects(apiOf({ collision }, local).collision({ id: 7 }), /people.Edit/);
  assert.equal(writes, 0);
});

test("an explicit provider per operation refuses ambiguity and never sends unregistered calls", async () => {
  const calls: string[] = [];
  const local = localOperations([localOperation(get, (input) => String(input.id))]);
  const external = localOperations([
    localOperation(edit, (input, options) => {
      calls.push(options.idempotencyKey!);
      return input.name;
    }),
  ]);
  const reads = { operations: [get], transport: local };
  const writes = { operations: [edit], transport: external };
  assert.throws(() => composeOperations([reads, reads]), /people.Get/);
  assert.throws(
    () =>
      composeOperations([{ operations: [{ ...edit, identity: " " }], transport: external }]),
    /identity/,
  );
  const missing = operation<{ id: number }, string>({ ...get, identity: "other.Get" });
  const api = apiOf({ get, edit, missing }, composeOperations([reads, writes]));
  assert.equal(await api.get({ id: 0 }), "0");
  assert.equal(await api.edit({ id: 7, name: "new" }, { idempotencyKey: "edit-7" }), "new");
  await assert.rejects(api.missing({ id: 7 }), OperationNotPublished);
  assert.deepEqual(calls, ["edit-7"]);
});

test("a provider owns its wire binding and receives no cancelled request", async () => {
  const published = operation<{ id: number }, string>({
    ...get,
    rpc: { method: "people.get" },
  });
  const calls: string[] = [];
  const remote: OperationTransport = {
    async call(operation) {
      calls.push(operation.rpc?.method ?? "unknown");
      throw new Error("unreachable");
    },
  };
  const api = apiOf({ get }, routeOperations(localOperations([]), remote, [published]));
  await assert.rejects(api.get({ id: 7 }, { signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  await assert.rejects(api.get({ id: 7 }), /unreachable/);
  assert.deepEqual(calls, ["people.get"]);
});

test("a vendor response is decoded once at the boundary, even for a backend without Sincpro DTOs", async () => {
  let attempts = 0;
  const external: OperationTransport = {
    async call<Response>() {
      attempts++;
      return (attempts === 1 ? { display_name: "María" } : { error: "invalid" }) as Response;
    },
  };
  const personName = withResponseDecoder(edit, (response) => {
    if (
      !response ||
      typeof response !== "object" ||
      !("display_name" in response) ||
      typeof response.display_name !== "string"
    )
      throw new Error("Missing display name");
    return response.display_name;
  });
  const api = apiOf(
    { edit },
    composeOperations([{ operations: [personName], transport: external }]),
  );
  const input = { id: 7, name: "María" };
  assert.equal(await api.edit(input), "María");
  await assert.rejects(
    api.edit(input),
    (error) => failureOf(error).kind === "unknown_outcome",
  );
  assert.equal(attempts, 2);
});

test("empty answers are accepted only for an explicit empty command response", async () => {
  assert.equal(emptyCommandResponse(null), null);
  assert.equal(emptyCommandResponse({}), null);
  for (const response of [undefined, [], { status: "refused" }, false, 0, ""])
    assert.throws(() => emptyCommandResponse(response));
});

test("a router is a screens transport only when every reachable provider already traces screen calls", async () => {
  const { screensOperations } = await import("@sincpro/client-framework");
  const plain = localOperations([]);
  const instrumented = screensOperations(plain);
  const onlyScreens = composeOperations([
    { operations: [get, edit], transport: instrumented },
  ]);
  assert.equal(screensOperations(onlyScreens), onlyScreens);
  const mixed = routeOperations(plain, instrumented, [get]);
  assert.notEqual(screensOperations(mixed), mixed);
  const all = routeOperations(instrumented, instrumented, [edit]);
  assert.equal(screensOperations(all), all);
  const localOnly = routeOperations(instrumented, plain, []);
  assert.equal(screensOperations(localOnly), localOnly);
});

test("screen instrumentation covers validation after an instrumented provider returns", async () => {
  const { screensOperations } = await import("@sincpro/client-framework");
  const transport = screensOperations(localOperations([localOperation(get, () => "bad")]));
  const decoded = composeOperations([
    {
      transport,
      operations: [
        withResponseDecoder(get, () => {
          throw new Error("malformed");
        }),
      ],
    },
  ]);
  const screen = screensOperations(decoded);
  assert.notEqual(screen, decoded);
  await assert.rejects(apiOf({ get }, screen).get({ id: 7 }), /Invalid response/);
});

test("a closed module validates every owner before a provider is called", () => {
  let calls = 0;
  const transport = localOperations([
    localOperation(get, () => {
      calls++;
      return "name";
    }),
  ]);
  const reads = { transport, operations: [get] };
  const required = [get, edit];
  assert.throws(() => composeOperations([reads], required), OperationNotPublished);
  assert.throws(() => composeOperations([reads], []), /Unexpected operation: people.Get/);
  assert.throws(() => composeOperations([reads, reads], required), /Duplicate operation/);
  assert.throws(() => composeOperations([reads], [get, get]), /Duplicate operation/);
  assert.throws(() => composeOperations([reads], [{ ...get, query: false }]), /Incompatible/);
  assert.throws(
    () => composeOperations([reads], [{ ...get, identity: " " }]),
    /Missing operation identity/,
  );
  assert.equal(calls, 0);
});

test("a hybrid register keeps a lost authorization on the selected provider", async () => {
  const prices = operation<{ sku: string }, string>({ ...get, identity: "pos.Price" });
  const cash = operation<{ id: number }, string>({ ...edit, identity: "pos.RecordCash" });
  const card = operation<{ id: number }, string>({ ...edit, identity: "pos.Authorize" });
  const seen: string[] = [];
  const local = localOperations([
    localOperation(prices, () => "10.50"),
    localOperation(cash, ({ id }) => {
      seen.push("cash-" + id);
      return "paid";
    }),
    localOperation(card, () => {
      throw Error("unsafe fallback");
    }),
  ]);
  const remote = localOperations([
    localOperation(card, (_, options) => {
      seen.push(options.idempotencyKey!);
      throw Error("lost response");
    }),
  ]);
  const contract = { prices, cash, card };
  const api = apiOf(
    contract,
    composeOperations(
      [
        { transport: local, operations: [prices, cash] },
        { transport: remote, operations: [{ ...card, rpc: { method: "pos.authorize" } }] },
      ],
      Object.values(contract),
    ),
  );
  assert.equal(await api.prices({ sku: "1" }), "10.50");
  assert.equal(await api.cash({ id: 1 }), "paid");
  await assert.rejects(api.card({ id: 2 }, { idempotencyKey: "card-2" }), /lost response/);
  assert.deepEqual(seen, ["cash-1", "card-2"]);
});

test("execution profiles validate ownership before starting a provider", async () => {
  const { operationRuntime } = await import("@sincpro/mobile/operations");
  let starts = 0;
  const provider = {
    name: "prices",
    authority: "local" as const,
    operations: [get],
    transport: localOperations([localOperation(get, () => "local")]),
    async start() {
      starts++;
    },
  };
  assert.throws(() => operationRuntime("online", [get], [provider]), /incompatible/);
  assert.throws(
    () => operationRuntime("offline", [get], [{ ...provider, authority: "remote" }]),
    /incompatible/,
  );
  assert.throws(
    () => operationRuntime("offline-first", [get], [{ ...provider, authority: "deferred" }]),
    /query/,
  );
  assert.equal(starts, 0);
  for (const [profile, authority] of [
    ["offline", "local"],
    ["offline-first", "replicated"],
    ["online", "remote"],
    ["hybrid", "local"],
  ] as const) {
    const runtime = operationRuntime(profile, [get], [{ ...provider, authority }]);
    await Promise.all([runtime.start(), runtime.start()]);
    assert.deepEqual(runtime.route(get.identity), { provider: "prices", authority });
    assert.equal(await apiOf({ get }, runtime.transport).get({ id: 1 }), "local");
    await runtime.stop();
  }
  assert.equal(starts, 4);
});

test("suspension drains accepted operations, rejects new ones and preserves the write result", async () => {
  const { operationRuntime } = await import("@sincpro/mobile/operations");
  const gate = Promise.withResolvers<string>();
  const began = Promise.withResolvers<void>();
  const events: string[] = [];
  const runtime = operationRuntime(
    "hybrid",
    [edit],
    [
      {
        name: "billing",
        authority: "remote",
        operations: [edit],
        transport: localOperations([
          localOperation(edit, () => {
            began.resolve();
            return gate.promise;
          }),
        ]),
        async suspend() {
          events.push("suspend");
        },
        async resume() {
          events.push("resume");
        },
      },
    ],
  );
  const api = apiOf({ edit }, runtime.transport);
  const pay = () => api.edit({ id: 1, name: "payment" });
  await assert.rejects(pay(), /idle/);
  await runtime.start();
  const pending = pay();
  await began.promise;
  const suspended = runtime.suspend();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(runtime.health().active, 1);
  await assert.rejects(pay(), /suspending/);
  assert.deepEqual(events, []);
  gate.resolve("accepted");
  assert.equal(await pending, "accepted");
  await suspended;
  await assert.rejects(pay(), /suspended/);
  await runtime.resume();
  assert.deepEqual(events, ["suspend", "resume"]);
  await runtime.stop();
});

test("failed startup keeps operations closed and allows ordered recovery", async () => {
  const { operationRuntime } = await import("@sincpro/mobile/operations");
  const stopped: string[] = [];
  let fail = true;
  const base = { authority: "local" as const, transport: localOperations([]) };
  const runtime = operationRuntime(
    "offline",
    [],
    [
      {
        ...base,
        name: "db",
        operations: [],
        async stop() {
          stopped.push("db");
        },
      },
      {
        ...base,
        name: "engine",
        operations: [],
        async start() {
          if (fail) throw Error("migration");
        },
        async stop() {
          stopped.push("engine");
        },
      },
    ],
  );
  await assert.rejects(runtime.start(), /migration/);
  assert.equal(runtime.health().phase, "failed");
  await runtime.stop();
  assert.deepEqual(stopped, ["engine", "db"]);
  fail = false;
  await runtime.start();
  assert.equal(runtime.health().phase, "ready");
  await runtime.stop();
});
