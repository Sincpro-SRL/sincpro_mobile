import type { RemoteOperation } from "@sincpro/client-framework";

/** The operation's identity is stable across wires, its effect on records must be too. */
export function verifyContract(request: RemoteOperation, published: RemoteOperation) {
  if (request === published) return;
  function sameNames(left: readonly string[] = [], right: readonly string[] = []) {
    const expected = [...right].sort();
    return (
      left.length === right.length &&
      [...left].sort().every((name, index) => name === expected[index])
    );
  }
  if (
    request.query !== published.query ||
    request.role !== published.role ||
    request.mints !== published.mints ||
    Boolean(request.streamed) !== Boolean(published.streamed) ||
    !sameNames(request.entities, published.entities) ||
    !sameNames(request.many, published.many) ||
    !sameNames(Object.keys(request.targets), Object.keys(published.targets)) ||
    Object.entries(request.targets).some(
      ([entity, field]) => published.targets[entity] !== field,
    )
  )
    throw new Error("Incompatible operation contract: " + request.identity);
}

export function register<T>(registry: Map<string, T>, identity: string, value: T) {
  if (!identity.trim()) throw new Error("Missing operation identity");
  if (registry.has(identity)) throw new Error("Duplicate operation: " + identity);
  registry.set(identity, value);
}
