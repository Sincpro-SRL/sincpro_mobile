import type { BoundedContext } from "@sincpro/client-framework";
import type { DocumentRepository } from "@sincpro/mobile/adapters/repositories/documents";
import type { Notifier } from "@sincpro/mobile/domain/notifier";

import type { Customer } from "../domain/customer";

export interface CustomersDependencies {
  customers: Pick<DocumentRepository<Customer>, "search" | "get" | "save">;
  notifier: Notifier;
}

export function registerDependencies(
  bus: BoundedContext<CustomersDependencies>,
  ports: CustomersDependencies,
) {
  return bus
    .addDependency("customers", ports.customers)
    .addDependency("notifier", ports.notifier);
}
