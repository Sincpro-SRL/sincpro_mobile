import {
  criteriaOf,
  type Selection,
  SelectionTooLarge,
  sizeOf,
} from "@sincpro/client-framework";
import type { Resource } from "@sincpro/criteria";

export { type RecordPiece, extensionPoint as recordPoint } from "../composer/extensions";

/** Explicit, bounded materialisation. A dropped filter must never widen a bulk operation. */
export async function selectionKeys<T extends object>(
  selection: Selection<NoInfer<T>>,
  options: {
    source: Resource<T>;
    key: (row: T) => string;
    identity: keyof T & string;
    limit: number;
    signal?: AbortSignal;
  },
): Promise<readonly string[]> {
  const { source, key, identity, limit, signal } = options;
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid selection limit");
  signal?.throwIfAborted();
  const size = sizeOf(selection);
  if (size != null && size > limit) throw new SelectionTooLarge(limit, size);
  if (selection.by === "keys") return selection.keys;
  const rows: string[] = [],
    included = new Set<string>();
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    signal?.throwIfAborted();
    const page = await source.page(
      {
        selection: criteriaOf(selection, identity),
        pagination: { limit: limit + 1 - rows.length, strategy: { token: cursor ?? null } },
        count: "none",
      },
      signal,
    );
    signal?.throwIfAborted();
    if (page.dropped.length) throw new Error("Selection filter was not applied");
    for (const row of page.rows) {
      const id = key(row);
      if (included.has(id)) throw new Error("Duplicate selection key");
      included.add(id);
      rows.push(id);
      if (rows.length > limit) throw new SelectionTooLarge(limit, null);
    }
    cursor = page.cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("Repeated selection cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return rows;
}
