import type { BoundedContext } from "@sincpro/client-framework";
import { authorizedUnit, type OfflineSession } from "@sincpro/mobile/offline";

import type { Permission } from "../domain";

export interface PosDependencies {
  session: OfflineSession<Permission>;
  transact: typeof authorizedUnit;
}

export function registerDependencies(
  posBoundedContext: BoundedContext<PosDependencies>,
  session: OfflineSession<Permission>,
) {
  posBoundedContext.addDependency("session", session);
  posBoundedContext.addDependency("transact", authorizedUnit);
}
