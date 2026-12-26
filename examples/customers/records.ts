import type { CommandBus } from "@sincpro/client-framework";
import { defineRecords } from "@sincpro/mobile/records";

import { type Customer, GetCustomer, ListCustomers, RenameCustomer } from "./domain/customer";

export type CustomerDraft = { name: string };

export function customerRecords(bus: CommandBus) {
  return defineRecords<Customer, string, CustomerDraft>({
    bus,
    key: (row) => row.uuid,
    get: (id) => new GetCustomer(id),
    search: (asked) => new ListCustomers(asked),
    draft: (row) => ({ name: row.name ?? "" }),
    save: (row, draft) => new RenameCustomer(row.uuid, row.version, draft.name),
    validate: ({ name }) =>
      name.trim() ? [] : [{ id: "name", label: "Nombre", message: "Escribe un nombre." }],
  });
}
