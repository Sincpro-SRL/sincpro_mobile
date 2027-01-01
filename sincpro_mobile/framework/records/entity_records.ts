import {
  type EntityOperations,
  type OperationTransport,
  recordOf,
  type Records as EntityRecords,
} from "@sincpro/client-framework";
import { keyFieldOf } from "@sincpro/client-framework/records";
import type { AnyRecord, Criteria } from "@sincpro/criteria";

import type { RecordDefinition, RecordKey } from "./definition";
import { recordsFromService } from "./service";

/** What a person changes of a record of any source, and who answers it. */
export interface RecordEditing<
  T extends object,
  K extends RecordKey,
  D extends object,
> extends Pick<RecordDefinition<T, K, D>, "draft" | "validate" | "issuesOf" | "equal"> {
  /** Who answers the operations of a service. Records with a repository of their own ask themselves. */
  operations?: OperationTransport;
  /** What is stored of a draft, in the fields of the record. Without it, they are the draft's own. */
  values?: (draft: Readonly<D>, original: T) => Partial<T>;
}

/** Nobody else answers: a repository of its own does. */
const nobody: OperationTransport = {
  call: ({ identity }) =>
    Promise.reject(
      new TypeError(`Nobody answers ${identity}: give editableRecords its \`operations\``),
    ),
};

/**
 * The records of an entity, wherever they come from, for the list, the lookup and the editor of this
 * library: SQLite documents (`DocumentRecords`), a service's contract, another company's API.
 *
 *     const tickets = editableRecords(supportTickets, { draft: ({ title }) => ({ title }) });
 *     const source = tickets.list();
 *     const session = new RecordSession(tickets, trail, onLeave);
 *
 * Only what changed of a draft is stored. Each question is a use case of the entity's own bounded
 * context, as it is for a screen of the web.
 */
export function editableRecords<
  T extends object,
  D extends object,
  K extends RecordKey = string,
  O extends EntityOperations = EntityOperations,
>(
  records: EntityRecords<T, O>,
  { operations = nobody, values, ...editing }: RecordEditing<T, K, D>,
) {
  const access = records.access(operations);
  const field = keyFieldOf(records);
  const changedOf = (original: T, draft: Readonly<D>): Partial<T> => {
    const before = editing.draft(original);
    const changed: Partial<T> = {};
    for (const name of Object.keys(draft) as (keyof D)[])
      if (!Object.is(before[name], draft[name]))
        Object.assign(changed, { [name]: draft[name] });
    return changed;
  };
  return recordsFromService<T, K, D>(records.domain, {
    ...editing,
    key: (row) => Reflect.get(row, field) as K,
    async read(key, signal) {
      return (await access.get(String(key), { signal })).record;
    },
    search: (criteria, signal) => access.search(criteria as Criteria, { signal }),
    async write(original, draft) {
      const stored = values?.(draft, original) ?? changedOf(original, draft);
      const answer = await access.save({
        id: String(Reflect.get(original, field)),
        original: original as AnyRecord,
        form: original as AnyRecord,
        values: stored as AnyRecord,
        changed: Object.keys(stored),
        draft: null,
      });
      return recordOf<T>(answer, records.meta ?? null, records.key).record;
    },
  });
}
