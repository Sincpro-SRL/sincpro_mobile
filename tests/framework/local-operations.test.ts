import assert from "node:assert/strict";
import test from "node:test";

import {
  apiOf,
  type Change,
  changeFeed,
  operation,
  OperationNotPublished,
} from "@sincpro/client-framework";
import { localOperation, localOperations, routeOperations } from "@sincpro/mobile/records";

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
