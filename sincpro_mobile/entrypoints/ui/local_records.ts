import { type CriteriaFor, merge, plain } from "@sincpro/criteria";
import type { Entity } from "@sincpro/mobile/domain/entity/entity";
import type { AnyClass } from "@sincpro/mobile/domain/entity/relations";
import {
  defineRecords,
  type RecordDefinition,
  type RecordKey,
} from "@sincpro/mobile/records";
import {
  CommandFindEntities,
  CommandGetEntity,
  CommandSearchEntities,
  commonBoundedContext,
} from "@sincpro/mobile/services";

export interface LocalRecordOptions<
  T extends Entity,
  K extends RecordKey,
  D extends object,
> extends Omit<RecordDefinition<T, K, D>, "get" | "search"> {
  scope?: CriteriaFor<T>;
}

/** Generic SQLite reads, domain writes. The key matches the entity's DEFAULT_GET_ID. */
export function localRecords<T extends Entity, K extends RecordKey, D extends object>(
  entity: AnyClass<T>,
  options: LocalRecordOptions<T, K, D>,
) {
  const { scope = {}, readBus = commonBoundedContext, ...definition } = options;
  const fixed = plain(scope);
  const records = defineRecords<T, K, D>({
    ...definition,
    readBus,
    get: (key) => new CommandGetEntity(entity, key, fixed),
    search: (asked) => new CommandSearchEntities(entity, merge<T>(fixed, asked)),
  });
  return {
    ...records,
    async find(text: string, limit = 25) {
      if (!Number.isSafeInteger(limit) || limit < 1)
        throw new RangeError("Invalid lookup limit");
      const asked = merge<T>(fixed, { pagination: { limit }, count: "none" });
      const page = await readBus.execute(new CommandFindEntities(entity, text, asked));
      return page.rows;
    },
  };
}
