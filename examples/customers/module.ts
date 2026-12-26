import { DomainModule } from "@sincpro/mobile/framework/domain_module";

import {
  type CustomersDependencies,
  registerDependencies,
} from "./infrastructure/dependencies";
import { customerRecords } from "./records";
import { customersBoundedContext } from "./services";

export class CustomersModule extends DomainModule {
  readonly key = "customers";
  readonly name = "Clientes";
  readonly bus;
  readonly records;
  readonly source;
  constructor(ports: CustomersDependencies) {
    super();
    this.bus = registerDependencies(customersBoundedContext.fresh(), ports);
    this.records = customerRecords(this.bus);
    this.source = this.records.list();
  }
  override boundedContexts() {
    return [this.bus];
  }
}
