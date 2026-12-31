import { sql } from "@sincpro/mobile/domain/database";
import { AggregateNotFound } from "@sincpro/mobile/exceptions";

import { Permission, type Price, ReadPrice } from "../domain";
import { Feature } from "../infrastructure/framework";
import { checkKey } from "./common";

export class GetPrice extends Feature<ReadPrice, Price> {
  async execute({ owner, sku }: ReadPrice) {
    const access = this.session.require(Permission.READ, owner);
    checkKey(sku);
    return this.transact(access, async ({ sql: tx }) => {
      const price = tx.first<Price>(
        sql`SELECT sku,CAST(units AS TEXT) units FROM pos_catalog WHERE company=${access.owner.company} AND sku=${sku}`,
      );
      if (!price) throw new AggregateNotFound("Unknown product");
      return { sku: price.sku, units: price.units };
    });
  }
}
