import { type ChangeFeed, jsonRpcOperations } from "@sincpro/client-framework";

/** Async functions supplied by the optional Expo module. The host owns the interpreter. */
export interface PythonRuntime {
  start(): Promise<void>;
  dispatch(request: string, idempotencyKey: string | null): Promise<string>;
}

interface PublishedContract {
  readonly bindings: { readonly rpc: Readonly<Record<string, { readonly method: string }>> };
}

const starting = new WeakMap<PythonRuntime, Promise<void>>();

function ready(runtime: PythonRuntime) {
  let pending = starting.get(runtime);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => runtime.start())
      .catch((error) => {
        starting.delete(runtime);
        throw error;
      });
    starting.set(runtime, pending);
  }
  return pending;
}

/** Reuse the generated client's JSON-RPC binding in process, with no HTTP listener. */
export async function pythonGateway(
  runtime: PythonRuntime,
  contract: PublishedContract,
  changes?: ChangeFeed,
) {
  const methods = new Set(
    Object.values(contract.bindings.rpc).map((binding) => binding.method),
  );
  if (
    !methods.size ||
    [...methods].some((method) => typeof method !== "string" || !method.trim())
  )
    throw new TypeError("Missing published Python methods");
  await ready(runtime);
  return jsonRpcOperations({
    endpoint: "sincpro:python",
    changes,
    async fetch(_, request) {
      request?.signal?.throwIfAborted();
      const body = request?.body;
      if (typeof body !== "string") throw new TypeError("Invalid Python request");
      const { method, id } = JSON.parse(body);
      if (!methods.has(method)) throw new TypeError("Unpublished Python method");
      const key = new Headers(request?.headers).get("Idempotency-Key");
      const response = await runtime.dispatch(body, key);
      const reply = JSON.parse(response);
      if (
        reply?.jsonrpc !== "2.0" ||
        reply.id !== id ||
        Object.hasOwn(reply, "error") === Object.hasOwn(reply, "result")
      )
        throw new TypeError("Invalid Python reply");
      return new Response(response);
    },
  });
}
