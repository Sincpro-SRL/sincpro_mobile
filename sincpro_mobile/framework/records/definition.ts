import type { Command, CommandBus, Query } from "@sincpro/client-framework";
import {
  type Criteria,
  type CriteriaFor,
  merge,
  type Page,
  plain,
  resource,
} from "@sincpro/criteria";
import { requireQuery } from "@sincpro/mobile/domain/reads/queries";

export type RecordKey = string | number;
export interface RecordIssue {
  id: string;
  label: string;
  message: string;
  section?: string;
}

export interface RecordDefinition<T extends object, K extends RecordKey, D extends object> {
  bus: CommandBus;
  readBus?: CommandBus;
  key: (record: T) => K;
  get: (key: K) => Query<T>;
  search: (criteria: Criteria<T>) => Query<Page<T>>;
  draft: (record: T) => D;
  /** Carry the expected version from the original record in the write Command. */
  save: (original: T, draft: Readonly<D>) => Command<T>;
  validate?: (draft: Readonly<D>, original: T) => readonly RecordIssue[];
  issuesOf?: (error: unknown) => readonly RecordIssue[];
  equal?: (a: Readonly<D>, b: Readonly<D>) => boolean;
}

export function defineRecords<T extends object, K extends RecordKey, D extends object>(
  definition: RecordDefinition<T, K, D>,
) {
  const { bus, readBus = bus, search, get, save } = definition;
  return {
    ...definition,
    list(scope: CriteriaFor<T> = {}) {
      const fixed = plain(scope);
      return resource<T>((asked, signal) =>
        readBus.execute(requireQuery(search(merge<T>(fixed, asked))), { signal }),
      );
    },
    lookup(
      query: (text: string) => CriteriaFor<T>,
      describe: (row: T) => { label: string; description?: string; disabled?: boolean },
      limit = 25,
    ) {
      if (!Number.isSafeInteger(limit) || limit < 1)
        throw new RangeError("Invalid lookup limit");
      return async (text: string) => {
        const asked = merge<T>(plain(query(text)), { pagination: { limit }, count: "none" });
        const page = await readBus.execute(requireQuery(search(asked)));
        return page.rows.map((row) => ({ ...describe(row), value: definition.key(row) }));
      };
    },
    read(id: K, signal?: AbortSignal) {
      return readBus.execute(requireQuery(get(id)), { signal });
    },
    write(record: T, draft: Readonly<D>) {
      return bus.execute(save(record, draft));
    },
  };
}
export type Records<T extends object, K extends RecordKey, D extends object> = ReturnType<
  typeof defineRecords<T, K, D>
>;

/** The capabilities of one editable record. A detail screen never needs a collection or a transport. */
export type RecordEditor<T extends object, K extends RecordKey, D extends object> = Pick<
  Records<T, K, D>,
  "key" | "read" | "draft" | "write" | "validate" | "issuesOf" | "equal"
>;

/** Stable order of the loaded rows, frozen when the user opens a record. */
export function recordTrail<T, K extends RecordKey>(
  rows: readonly T[],
  key: (row: T) => K,
): readonly K[] {
  const ids = rows.map((row) => key(row));
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate record key");
  return Object.freeze(ids);
}
