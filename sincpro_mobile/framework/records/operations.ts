import {
  type ChangeFeed,
  changeFeed,
  changeOf,
  type Operation,
  OperationNotPublished,
  type OperationOptions,
  type OperationTransport,
  type RemoteOperation,
} from "@sincpro/client-framework";

export interface LocalOperation {
  readonly operation: RemoteOperation;
  invoke(input: unknown, options: OperationOptions): unknown;
}

/** Erase the type pair only after verifying both sides against the published contract. */
export function localOperation<I, O>(
  operation: Operation<I, O>,
  run: (input: NoInfer<I>, options: OperationOptions) => NoInfer<O> | Promise<NoInfer<O>>,
): LocalOperation {
  return { operation, invoke: (input, options) => run(input as I, options) };
}
export function localOperations(
  bindings: readonly LocalOperation[],
  changes: ChangeFeed = changeFeed(),
): OperationTransport {
  const byName = new Map(bindings.map((b) => [b.operation.identity, b]));
  if (byName.size !== bindings.length) throw new Error("Duplicate local operation");
  return {
    async call<T>(
      operation: RemoteOperation,
      input: unknown,
      options: OperationOptions = {},
    ) {
      const binding = byName.get(operation.identity);
      if (!binding) throw new OperationNotPublished(operation.identity, "local");
      options.signal?.throwIfAborted();
      const result = await binding.invoke(input, options);
      const change = changeOf(binding.operation, input);
      if (change) changes.announce(change);
      return result as T;
    },
  };
}

/** Move one operation at a time. A failed write must never fall through to a second backend. */
export function routeOperations(
  local: OperationTransport,
  remote: OperationTransport,
  published: readonly RemoteOperation[],
): OperationTransport {
  const identities = new Set(published.map((operation) => operation.identity));
  return {
    call<T>(operation: RemoteOperation, input: unknown, options?: OperationOptions) {
      return (identities.has(operation.identity) ? remote : local).call<T>(
        operation,
        input,
        options,
      );
    },
  };
}
