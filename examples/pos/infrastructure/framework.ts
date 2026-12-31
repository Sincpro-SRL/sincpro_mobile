import { BoundedContext, servicesWith } from "@sincpro/client-framework";
import {
  AggregateNotFound,
  DomainValidationError,
  StaleAggregate,
} from "@sincpro/mobile/exceptions";
import { OfflineAccessDenied } from "@sincpro/mobile/offline";

import type { PosDependencies } from "./dependencies";

export const { Feature, ApplicationService } = servicesWith<PosDependencies>();
export function createPosBoundedContext() {
  return new BoundedContext<PosDependencies>("pos").expectErrors(
    AggregateNotFound,
    DomainValidationError,
    StaleAggregate,
    OfflineAccessDenied,
  );
}
export type PosBoundedContext = ReturnType<typeof createPosBoundedContext>;
