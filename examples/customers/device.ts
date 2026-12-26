import { sqliteDocuments } from "@sincpro/mobile/adapters/repositories/document.repository";
import { deviceNotifier } from "@sincpro/mobile/infrastructure/ui/activity";

import { Customer } from "./domain/customer";
import { CustomersModule } from "./module";

/** Compose once in the host. The repository opens its table on first use. */
export function createCustomersModule() {
  return new CustomersModule({
    customers: sqliteDocuments(Customer, "customers"),
    notifier: deviceNotifier,
  });
}
