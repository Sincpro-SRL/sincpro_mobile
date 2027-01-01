import { BoundedContext, Command, Feature, Query } from "@sincpro/client-framework";
import type { Criteria, Page } from "@sincpro/criteria";

import { defineRecords, type RecordDefinition, type RecordKey } from "./definition";

export interface RecordService<
  T extends object,
  K extends RecordKey,
  D extends object,
> extends Pick<
  RecordDefinition<T, K, D>,
  "key" | "draft" | "validate" | "issuesOf" | "equal"
> {
  read(key: K, signal?: AbortSignal): Promise<T>;
  search(query: Criteria<T>, signal?: AbortSignal): Promise<Page<T>>;
  write(original: T, draft: Readonly<D>): Promise<T>;
}

/** Bridge an existing service or generated client to the same list, lookup and editor. */
export function recordsFromService<T extends object, K extends RecordKey, D extends object>(
  name: string,
  service: RecordService<T, K, D>,
) {
  const recordsBoundedContext = new BoundedContext(name);
  class Get extends Query<T> {
    constructor(readonly key: K) {
      super();
    }
  }
  class Search extends Query<Page<T>> {
    constructor(readonly query: Criteria<T>) {
      super();
    }
  }
  class Write extends Command<T> {
    constructor(
      readonly original: T,
      readonly draft: Readonly<D>,
    ) {
      super();
    }
  }
  recordsBoundedContext.feature(Get)(
    class ReadRecord extends Feature<Get, T> {
      execute({ key }: Get) {
        return service.read(key, this.signal);
      }
    },
  );
  recordsBoundedContext.feature(Search)(
    class SearchRecords extends Feature<Search, Page<T>> {
      execute({ query }: Search) {
        return service.search(query, this.signal);
      }
    },
  );
  recordsBoundedContext.feature(Write)(
    class WriteRecord extends Feature<Write, T> {
      execute({ original, draft }: Write) {
        return service.write(original, draft);
      }
    },
  );
  return defineRecords<T, K, D>({
    bus: recordsBoundedContext,
    key: (row) => service.key(row),
    draft: (row) => service.draft(row),
    validate: service.validate?.bind(service),
    issuesOf: service.issuesOf?.bind(service),
    equal: service.equal?.bind(service),
    get: (key) => new Get(key),
    search: (q) => new Search(q),
    save: (r, d) => new Write(r, d),
  });
}
