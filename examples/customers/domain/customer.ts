import { Command, Query } from "@sincpro/client-framework";
import { Entity } from "@sincpro/mobile/domain/entity";
import { Search } from "@sincpro/mobile/domain/reads";
import { ChecksFailed } from "@sincpro/mobile/exceptions";

export class Customer extends Entity {
  active = true;
  rename(name: string) {
    if (!name.trim())
      throw new ChecksFailed([
        { path: ["name"], rule: "required", message: "Escribe un nombre." },
      ]);
    this.name = name.trim();
  }
}

export class ListCustomers extends Search(Customer) {}
export class GetCustomer extends Query<Customer> {
  constructor(readonly id: string) {
    super();
  }
}
export class RenameCustomer extends Command<Customer> {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly name: string,
  ) {
    super();
  }
}
