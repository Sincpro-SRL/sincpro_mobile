import {
  bindableOperations,
  type ChangeFeed,
  changeFeed,
  changeOf,
  type Operation,
  OperationNotPublished,
  type OperationOptions,
  type OperationTransport,
  type RemoteOperation,
} from "@sincpro/client-framework";

import { register, verifyContract } from "./contract";

export interface LocalOperation {
  readonly operation: RemoteOperation;
  invoke(input: unknown, options: OperationOptions): unknown;
}

/** Erase the type pair only after verifying both sides against the published contract. */
export function localOperation<Input, Output>(
  operation: Operation<Input, Output>,
  run: (
    input: NoInfer<Input>,
    options: OperationOptions,
  ) => NoInfer<Output> | Promise<NoInfer<Output>>,
): LocalOperation {
  return { operation, invoke: (input, options) => run(input as Input, options) };
}

export function localOperations(
  bindings: readonly LocalOperation[],
  changes: ChangeFeed = changeFeed(),
): OperationTransport {
  const byName = new Map<string, LocalOperation>();
  for (const binding of bindings) register(byName, binding.operation.identity, binding);
  return bindableOperations({
    async call<T>(
      operation: RemoteOperation,
      input: unknown,
      options: OperationOptions = {},
    ) {
      const binding = byName.get(operation.identity);
      if (!binding) throw new OperationNotPublished(operation.identity, "local");
      verifyContract(operation, binding.operation);
      options.signal?.throwIfAborted();
      const change = changeOf(binding.operation, input);
      const result = await binding.invoke(input, options);
      if (change) changes.announce(change);
      else options.signal?.throwIfAborted();
      return result as T;
    },
  });
}
