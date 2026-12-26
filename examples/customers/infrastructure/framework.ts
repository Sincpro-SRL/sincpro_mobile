import { BoundedContext, servicesWith } from "@sincpro/client-framework";
import { AggregateNotFound, ChecksFailed, StaleAggregate } from "@sincpro/mobile/exceptions";

import type { CustomersDependencies } from "./dependencies";

export const { Feature } = servicesWith<CustomersDependencies>();
export const customersBoundedContext = new BoundedContext<CustomersDependencies>(
  "customers",
).expectErrors(AggregateNotFound, ChecksFailed, StaleAggregate);
