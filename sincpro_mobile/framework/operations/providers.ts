import {
  bindableOperations,
  changeOf,
  type Operation,
  OperationNotPublished,
  type OperationOptions,
  type OperationTransport,
  type RemoteOperation,
  SCREENS,
} from "@sincpro/client-framework";

import { InvalidOperationResponse } from "../../exceptions";
import { register, verifyContract } from "./contract";

const decodeResponse = Symbol("decodeResponse");
type ProviderOperation = RemoteOperation & {
  readonly [decodeResponse]?: (response: unknown) => unknown;
};

/** Validate a single provider's wire response against the client operation's answer. */
export function withResponseDecoder<Input, Output>(
  operation: Operation<Input, Output>,
  decode: (response: unknown) => NoInfer<Output>,
): ProviderOperation {
  return { ...operation, [decodeResponse]: decode };
}

/** A Python JSON-RPC command returning None answers {} on the wire. */
export function emptyCommandResponse(response: unknown): null {
  if (response === null) return null;
  if (
    typeof response === "object" &&
    Object.getPrototypeOf(response) === Object.prototype &&
    !Object.keys(response).length
  )
    return null;
  throw new TypeError("Expected an empty command response");
}

export interface OperationProvider {
  readonly transport: OperationTransport;
  readonly operations: readonly ProviderOperation[];
}

function dispatch(
  providers: readonly OperationProvider[],
  unlisted?: OperationTransport,
  required?: readonly RemoteOperation[],
): OperationTransport {
  const routes = new Map<
    string,
    { operation: ProviderOperation; transport: OperationTransport }
  >();
  for (const { operations, transport } of providers)
    for (const operation of operations)
      register(routes, operation.identity, { operation, transport });
  if (required) {
    const contract = new Map<string, RemoteOperation>();
    for (const operation of required) register(contract, operation.identity, operation);
    for (const [identity, operation] of contract) {
      const route = routes.get(identity);
      if (!route) throw new OperationNotPublished(identity, "mobile");
      verifyContract(operation, route.operation);
    }
    for (const identity of routes.keys()) {
      if (!contract.has(identity)) throw new Error("Unexpected operation: " + identity);
    }
  }
  const publishedRoutes = [...routes.values()];
  const traced =
    (routes.size > 0 || unlisted !== undefined) &&
    (!unlisted || unlisted[SCREENS] === true) &&
    publishedRoutes.every(
      ({ operation, transport }) => transport[SCREENS] === true && !operation[decodeResponse],
    );
  return bindableOperations({
    ...(traced ? { [SCREENS]: true as const } : {}),
    async call<T>(operation: RemoteOperation, input: unknown, options?: OperationOptions) {
      const route = routes.get(operation.identity);
      const transport = route?.transport ?? unlisted;
      if (!transport) throw new OperationNotPublished(operation.identity, "mobile");
      if (route) verifyContract(operation, route.operation);
      options?.signal?.throwIfAborted();
      const published = route?.operation ?? operation;
      const write = changeOf(published, input) !== undefined;
      const result = await transport.call<T>(published, input, options);
      if (!write) options?.signal?.throwIfAborted();
      const decode = route?.operation[decodeResponse];
      if (!decode) return result;
      try {
        return decode(result) as T;
      } catch (cause) {
        throw new InvalidOperationResponse(published.identity, write, cause);
      }
    },
  });
}

/** Pass the module contract to check exact coverage at composition, before the first call. */
export function composeOperations(
  providers: readonly OperationProvider[],
  required?: readonly RemoteOperation[],
): OperationTransport {
  return dispatch(providers, undefined, required);
}

/** Move one operation at a time. A failed write must never fall through to a second backend. */
export function routeOperations(
  local: OperationTransport,
  remote: OperationTransport,
  published: readonly RemoteOperation[],
): OperationTransport {
  return dispatch([{ transport: remote, operations: published }], local);
}
