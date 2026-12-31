import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  BoundedContext,
  changeFeed,
  Command,
  failureOf,
  jsonRpcOperations,
  servicesWith,
} from "@sincpro/client-framework";
import { generatedFilesOf } from "@sincpro/client-framework/codegen";
import { pythonGateway } from "@sincpro/mobile/python";
test("a Feature uses the generated Python client through the embedded JSON-RPC binding", async (context) => {
  const contract = JSON.parse(
    await readFile(new URL("../contracts/shipping.contract.json", import.meta.url), "utf8"),
  );
  const directory = await mkdtemp(join(process.cwd(), ".shipping-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const python = process.env.MOBILE_CONTRACT_PYTHON;
  function gateway(action, input) {
    execFileSync(python, ["-B", "tests/contracts/shipping.py", directory, action], {
      input,
      timeout: 60000,
    });
  }
  if (python) {
    gateway("export");
    assert.deepEqual(
      JSON.parse(await readFile(join(directory, "shipping.contract.json"), "utf8")),
      contract,
    );
  }
  const files = generatedFilesOf(contract);
  for (const [name, source] of Object.entries(files)) {
    const file = join(directory, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  const consumer = join(directory, "consumer.ts");
  await writeFile(
    consumer,
    `
    import {clientOf} from "./adapters/generated/client";
    import {jsonRpcOperations} from "@sincpro/client-framework";
    const client = clientOf(jsonRpcOperations({endpoint:"https://shipping.invalid/rpc"}));
    const answer: Promise<null> = client.shipment.confirm({shipment_id:"1",version:5});
    // @ts-expect-error Python requires the version
    client.shipment.confirm({shipment_id:"1"});
    // @ts-expect-error the version is numeric
    client.shipment.confirm({shipment_id:"1",version:"5"});
  `,
  );
  const ts = (await import("typescript")).default;
  const options = {
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const program = ts.createProgram([consumer], options);
  const errors = ts.getPreEmitDiagnostics(program);
  assert.equal(
    errors.length,
    0,
    ts.formatDiagnostics(errors, ts.createCompilerHost(options)),
  );

  await writeFile(
    join(directory, "adapters/package.json"),
    JSON.stringify({ type: "module" }),
  );
  const { clientOf } = await import(
    pathToFileURL(join(directory, "adapters/generated/client.ts")).href
  );
  const changes = changeFeed();
  const observed = [];
  changes.follow((change) => observed.push(change));
  const command = { shipment_id: "0123456789ab7cde8123456789abcdef", version: 5 };
  const idempotencyKey = "confirm-5";
  let starts = 0;
  const runtime = {
    async start() {
      starts++;
    },
    async dispatch(text, key) {
      const body = JSON.parse(text);
      assert.equal(body.method, "shipping.confirm_shipment");
      assert.equal(body.params.version, command.version);
      assert.equal(key, idempotencyKey);
      if (python) {
        gateway("call", JSON.stringify({ body: text, key }));
        return readFile(join(directory, "reply.json"), "utf8");
      }
      assert.deepEqual(body.params, command);
      return JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} });
    },
  };
  const [remote] = await Promise.all([
    pythonGateway(runtime, contract, changes),
    pythonGateway(runtime, contract, changes),
  ]);
  assert.equal(starts, 1);
  const http = jsonRpcOperations({
    endpoint: "https://shipping.invalid/rpc",
    changes: changeFeed(),
    async fetch(_, request) {
      assert.equal(new Headers(request.headers).get("Idempotency-Key"), idempotencyKey);
      const body = JSON.parse(request.body);
      assert.deepEqual(body.params, command);
      return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
    },
  });
  assert.deepEqual(await clientOf(http).shipment.confirm(command, { idempotencyKey }), {});
  const shippingBoundedContext = new BoundedContext("shipping");
  shippingBoundedContext.addDependency("client", clientOf(remote));
  class CommandConfirmShipment extends Command {
    constructor(input) {
      super();
      this.input = input;
    }
  }
  const { Feature } = servicesWith();
  shippingBoundedContext.feature(CommandConfirmShipment)(
    class ConfirmShipment extends Feature {
      async execute({ input }) {
        // The Python gateway serializes None as an empty object. This command has no payload.
        const reply = await this.client.shipment.confirm(input, { idempotencyKey });
        assert.deepEqual(reply, {});
      }
    },
  );
  await shippingBoundedContext.execute(new CommandConfirmShipment(command));
  if (python)
    await assert.rejects(
      shippingBoundedContext.execute(
        new CommandConfirmShipment({ ...command, shipment_id: "invalid" }),
      ),
      (error) => error.code === -32602 && failureOf(error).kind === "invalid",
    );
  assert.equal(observed.length, python ? 2 : 1);
  assert.deepEqual(observed[0].keys, { Shipment: [command.shipment_id] });
});

test("bootstrap retries, unpublished calls and cancellation never dispatch, and a lost write stays unknown", async () => {
  const contract = { bindings: { rpc: { confirm: { method: "shipping.confirm" } } } };
  let calls = 0,
    starts = 0;
  const runtime = {
    async start() {
      if (++starts === 1) throw Error("migrations");
    },
    async dispatch() {
      calls++;
      return '{"jsonrpc":"2.0","id":-1,"result":true}';
    },
  };
  await assert.rejects(pythonGateway(runtime, contract), /migrations/);
  const gateway = await pythonGateway(runtime, contract);
  const confirm = {
    identity: "shipping.Confirm",
    query: false,
    entities: [],
    targets: {},
    rpc: { method: "shipping.confirm" },
  };
  await assert.rejects(gateway.call({ ...confirm, rpc: { method: "other" } }, {}));
  await assert.rejects(gateway.call(confirm, {}, { signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  assert.equal(calls, 0);
  await assert.rejects(
    gateway.call(confirm, {}),
    (error) => failureOf(error).kind === "unknown_outcome",
  );
  assert.equal(calls, 1);
  assert.equal(starts, 2);
});
