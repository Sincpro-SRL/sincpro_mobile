import { sql } from "@sincpro/mobile/domain/database";
import { AggregateNotFound } from "@sincpro/mobile/exceptions";

import { Permission, ReadSale, type Sale } from "../domain";
import { Feature } from "../infrastructure/framework";
import { checkKey, registerOf } from "./common";

export class GetSale extends Feature<ReadSale, Sale> {
  async execute({ owner, id }: ReadSale) {
    const access = this.session.require(Permission.READ, owner);
    checkKey(id);
    const scope = registerOf(access.owner);
    return this.transact(access, async ({ sql: tx }) => {
      const sale = tx.first<Sale>(
        sql`SELECT id,sku,number,payment,CAST(units AS TEXT) units FROM pos_sale WHERE scope=${scope} AND id=${id}`,
      );
      if (!sale) throw new AggregateNotFound("Unknown sale");
      return { ...sale };
    });
  }
}
