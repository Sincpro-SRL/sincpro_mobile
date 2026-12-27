type Placement = { before?: string; after?: never } | { before?: never; after?: string };
export type RecordPiece<T> = T & { id: string } & Placement;
export interface Contribution<T extends object = object> {
  readonly point: symbol;
  readonly piece: RecordPiece<T>;
}
export function extensionPoint<T extends object>(name: string) {
  const point = Symbol(name);

  return {
    add(piece: RecordPiece<T>): Contribution<T> {
      return { point, piece };
    },
    collect(additions: readonly Contribution[]) {
      const parts = additions
        .filter((a) => a.point === point)
        .map((a) => a.piece as RecordPiece<T>);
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
