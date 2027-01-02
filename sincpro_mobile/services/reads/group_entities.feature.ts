import type { CriteriaFor } from "@sincpro/criteria";
import type { Entity } from "@sincpro/mobile/domain/entity/entity";
import type { AnyClass } from "@sincpro/mobile/domain/entity/relations";
import { GroupQuery } from "@sincpro/mobile/domain/reads/queries";
import { EntityReads } from "@sincpro/mobile/framework/entity_reads";
import { commonBoundedContext } from "@sincpro/mobile/infrastructure/framework";

export class CommandGroupEntities<T extends Entity> extends GroupQuery<T> {
  constructor(
    readonly entity: AnyClass<T>,
    criteria: CriteriaFor<T> = {},
  ) {
    super(criteria);
  }
}

/** The groups a criteria makes of any entity, over every one that matches, with their figures. */
@commonBoundedContext.feature(CommandGroupEntities)
export class GroupEntities extends EntityReads<CommandGroupEntities<Entity>> {}
