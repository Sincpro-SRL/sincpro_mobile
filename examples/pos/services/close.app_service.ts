import { sql } from "@sincpro/mobile/domain/database";
import { DomainValidationError, StaleAggregate } from "@sincpro/mobile/exceptions";

import { type Closing, CommandClose, Payment, Permission } from "../domain";
import { ApplicationService } from "../infrastructure/framework";
import { checkKey, registerOf } from "./common";

export class CloseRegister extends ApplicationService<CommandClose, Closing> {
  async execute({ owner, id }: CommandClose) {
    const access = this.session.require(Permission.CLOSE, owner);
    const scope = registerOf(access.owner);
    const { user } = access.owner;
    checkKey(id);
    return this.transact(access, async ({ sql: tx }) => {
      const previous = tx.first<Closing & { cashier: string }>(
        sql`SELECT cashier,CAST(total AS TEXT) total,CAST(cash AS TEXT) cash,count FROM pos_closing WHERE scope=${scope} AND id=${id}`,
      );
      if (previous) {
        if (previous.cashier !== user)
          throw new StaleAggregate("Closing identity already used");
        return { id, total: previous.total, cash: previous.cash, count: previous.count };
      }
      const { total, cash, count } =
        tx.first<Closing>(sql`SELECT COUNT(*) count,CAST(SUM(units) AS TEXT) total,
      CAST(SUM(CASE WHEN payment=${Payment.CASH} THEN units ELSE 0 END) AS TEXT) cash
      FROM pos_sale WHERE scope=${scope} AND closing IS NULL`)!;
      if (!count) throw new DomainValidationError("No open sales");
      tx.run(
        sql`INSERT INTO pos_closing(scope,id,cashier,total,cash,count) VALUES(${scope},${id},${user},${total},${cash},${count})`,
      );
      const linked = tx.run(
        sql`UPDATE pos_sale SET closing=${id} WHERE scope=${scope} AND closing IS NULL`,
      );
      if (linked.changes !== count) throw new StaleAggregate("Sales changed while closing");
      return { id, total, cash, count };
    });
  }
}
