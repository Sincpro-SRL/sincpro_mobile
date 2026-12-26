import { criteria } from "@sincpro/criteria";

import type { Customer } from "./domain/customer";
import type { CustomersModule } from "./module";

export function customerChoices(module: CustomersModule) {
  return module.records.lookup(
    (text) => criteria<Customer>().selection(["name", "like", text]),
    (row) => ({ label: row.name ?? row.uuid, disabled: !row.active }),
    10,
  );
}
