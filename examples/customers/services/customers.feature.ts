import type { Page } from "@sincpro/criteria";
import { metaOf } from "@sincpro/mobile/domain/reads";
import { AggregateNotFound, StaleAggregate } from "@sincpro/mobile/exceptions";

import { Customer, GetCustomer, ListCustomers, RenameCustomer } from "../domain/customer";
import { customersBoundedContext, Feature } from "../infrastructure/framework";

@customersBoundedContext.feature(ListCustomers)
export class SearchCustomers extends Feature<ListCustomers, Page<Customer>> {
  async execute({ criteria }: ListCustomers) {
    const page = await this.customers.search(criteria);
    return {
      rows: page.toArray(),
      cursor: page.cursor,
      count: page.total,
      meta: metaOf(Customer),
      dropped: [],
    };
  }
}

@customersBoundedContext.feature(GetCustomer)
export class ReadCustomer extends Feature<GetCustomer, Customer> {
  async execute({ id }: GetCustomer) {
    const row = await this.customers.get(id);
    if (!row) throw new AggregateNotFound("No se encontró el cliente.");
    return row;
  }
}

@customersBoundedContext.feature(RenameCustomer)
export class UpdateCustomer extends Feature<RenameCustomer, Customer> {
  async execute({ id, version, name }: RenameCustomer) {
    const row = await this.customers.get(id);
    if (!row) throw new AggregateNotFound("No se encontró el cliente.");
    if (row.version !== version) throw new StaleAggregate("El cliente cambió.");
    row.rename(name);
    await this.customers.save(row);
    this.notifier.notify({
      name: "customer.updated",
      title: "Cliente actualizado",
      message: name.trim(),
      variant: "success",
    });
    return row;
  }
}
