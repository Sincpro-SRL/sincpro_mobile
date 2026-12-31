import { Money } from "@sincpro/client-framework";
import { sql, storeAmount } from "@sincpro/mobile/domain/database";
import { DomainValidationError } from "@sincpro/mobile/exceptions";

import { CommandSetPrice, currency, Permission, scale } from "../domain";
import { Feature } from "../infrastructure/framework";
import { checkKey } from "./common";

export class SetPrice extends Feature<CommandSetPrice, void> {
  async execute({ owner, sku, amount }: CommandSetPrice) {
    const access = this.session.require(Permission.CATALOG, owner);
    checkKey(sku);
    const { units } = storeAmount(new Money(amount, currency), scale);
    if (BigInt(units) <= 0n) throw new DomainValidationError("Expected a positive price");
    await this.transact(access, async ({ sql: tx }) => {
      tx.run(sql`INSERT INTO pos_catalog(company,sku,units) VALUES(${access.owner.company},${sku},${units})
     ON CONFLICT(company,sku) DO UPDATE SET units=excluded.units`);
    });
  }
}
