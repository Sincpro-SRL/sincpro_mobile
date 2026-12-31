import { sql } from "@sincpro/mobile/domain/database";
import {
  AggregateNotFound,
  DomainValidationError,
  StaleAggregate,
} from "@sincpro/mobile/exceptions";

import { CommandSell, Payment, Permission, type Sale } from "../domain";
import { Feature } from "../infrastructure/framework";
import { checkKey, registerOf } from "./common";

export class Sell extends Feature<CommandSell, Sale> {
  async execute({ owner, id, sku, payment }: CommandSell) {
    const access = this.session.require(Permission.SELL, owner);
    const scope = registerOf(access.owner);
    const { company, user } = access.owner;
    checkKey(id);
    checkKey(sku);
    if (!Object.values(Payment).includes(payment))
      throw new DomainValidationError("Unknown payment");
    return this.transact(access, async ({ sql: tx }) => {
      const previous = tx.first<Sale & { cashier: string }>(
        sql`SELECT sku,payment,number,CAST(units AS TEXT) units,cashier FROM pos_sale WHERE scope=${scope} AND id=${id}`,
      );
      if (previous) {
        if (previous.cashier !== user || previous.sku !== sku || previous.payment !== payment)
          throw new StaleAggregate("Receipt identity already used");
        return { id, number: previous.number, sku, payment, units: previous.units };
      }
      const price = tx.first<{ units: string }>(
        sql`SELECT CAST(units AS TEXT) units FROM pos_catalog WHERE company=${company} AND sku=${sku}`,
      );
      if (!price) throw new AggregateNotFound("Unknown product");
      const { number } = tx.first<{ number: number }>(
        sql`SELECT COALESCE(MAX(number),0)+1 number FROM pos_sale WHERE scope=${scope}`,
      )!;
      tx.run(
        sql`INSERT INTO pos_sale(scope,id,cashier,number,sku,units,payment) VALUES(${scope},${id},${user},${number},${sku},${price.units},${payment})`,
      );
      return { id, number, sku, payment, units: price.units };
    });
  }
}
