import {
  criteriaOf,
  type Selection,
  SelectionTooLarge,
  sizeOf,
} from "@sincpro/client-framework";
import type { Resource } from "@sincpro/criteria";

type Placement = { before?: string; after?: never } | { before?: never; after?: string };
export type RecordPiece<T> = T & { id: string } & Placement;
export function recordPoint<T extends object>(name: string) {
  const point = Symbol(name);
  type Addition = { point: symbol; piece: RecordPiece<T> };
  return {
    add(piece: RecordPiece<T>): Addition {
      return { point, piece };
    },
    collect(additions: readonly Addition[]) {
      const parts = additions.filter((a) => a.point === point).map((a) => a.piece);
      const ids = new Set(parts.map((p) => p.id));
      if (ids.size !== parts.length) throw new Error("Duplicate addition to " + name);
      const predecessors = new Map(parts.map((p) => [p.id, new Set<string>()]));
      for (const p of parts) {
        if (p.before !== undefined) predecessors.get(p.before)?.add(p.id);
        if (p.after !== undefined && ids.has(p.after)) predecessors.get(p.id)!.add(p.after);
      }
      const result: RecordPiece<T>[] = [];
      while (predecessors.size) {
        const next = parts.find((p) => predecessors.get(p.id)?.size === 0);
        if (!next) throw new Error("Circular placement at " + name);
        result.push(next);
        predecessors.delete(next.id);
        for (const remaining of predecessors.values()) remaining.delete(next.id);
      }
      return result;
    },
  };
}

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
