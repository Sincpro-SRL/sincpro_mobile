import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { changeFeed, failureOf, jsonRpcOperations } from "@sincpro/client-framework";
import { generatedFilesOf } from "@sincpro/client-framework/codegen";
import {
  composeOperations,
  emptyCommandResponse,
  localOperation,
  localOperations,
  withResponseDecoder,
} from "@sincpro/mobile/operations";

test("one generated Python contract works locally and over JSON-RPC with the same typed client", async (context) => {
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
    import {clientOf, operations} from "./adapters/generated/client";
    import {localOperation, localOperations, withResponseDecoder} from "@sincpro/mobile/operations";
    const confirm = operations.CommandConfirmShipment;
    const transport = localOperations([localOperation(confirm, (command) => {
      const version: number = command.version;
      return null;
    })]);
    const client = clientOf(transport);
    // @ts-expect-error the response decoder must produce the generated answer
    withResponseDecoder(confirm, () => "approved");
    // @ts-expect-error Python requires the version
    client.shipment.confirm({shipment_id:"1"});
    // @ts-expect-error the mobile implementation must return the same answer as Python
    localOperation(confirm, () => "approved");
    // @ts-expect-error a handler cannot demand a field absent from this contract
    localOperation(confirm, (command: { password: string }) => null);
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
  const { operations, clientOf } = await import(
    pathToFileURL(join(directory, "adapters/generated/client.ts")).href
  );
  const changes = changeFeed();
  const observed = [];
  changes.follow((change) => observed.push(change));
  const command = { shipment_id: "0123456789ab7cde8123456789abcdef", version: 5 };
  const idempotencyKey = "confirm-5";
  const confirm = operations.CommandConfirmShipment;
  const local = localOperations(
    [
      localOperation(confirm, (input, options) => {
        assert.deepEqual(input, command);
        assert.equal(options.idempotencyKey, idempotencyKey);
        return null;
      }),
    ],
    changes,
  );
  const remote = jsonRpcOperations({
    endpoint: "https://shipping.invalid/rpc",
    changes,
    async fetch(_url, request) {
      const body = JSON.parse(request.body);
      assert.equal(body.method, "shipping.confirm_shipment");
      assert.equal(body.params.version, command.version);
      assert.equal(new Headers(request.headers).get("Idempotency-Key"), idempotencyKey);
      if (python) {
        gateway("call", request.body);
        return Response.json(
          JSON.parse(await readFile(join(directory, "reply.json"), "utf8")),
        );
      }
      assert.deepEqual(body.params, command);
      return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
    },
  });
  for (const transport of [local, remote]) {
    const operation =
      transport === remote ? withResponseDecoder(confirm, emptyCommandResponse) : confirm;
    const client = clientOf(composeOperations([{ operations: [operation], transport }]));
    assert.equal(await client.shipment.confirm(command, { idempotencyKey }), null);
    if (python && transport === remote)
      await assert.rejects(
        client.shipment.confirm({ ...command, shipment_id: "invalid" }, { idempotencyKey }),
        (error) => error.code === -32602 && failureOf(error).kind === "invalid",
      );
  }
  assert.equal(observed.length, python ? 3 : 2);
  assert.deepEqual(observed[0], observed[1]);
  assert.deepEqual(observed[0].keys, { Shipment: [command.shipment_id] });
});
