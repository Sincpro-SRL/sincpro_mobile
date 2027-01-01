import { BoundedContext, Command, Feature } from "@sincpro/client-framework";
import { criteria } from "@sincpro/criteria";
import { sqliteDocuments } from "@sincpro/mobile/documents";
import { Entity } from "@sincpro/mobile/domain/entity";
import { localRecords } from "@sincpro/mobile/entrypoints/ui/local_records";
import { AggregateNotFound, StaleAggregate } from "@sincpro/mobile/exceptions";

import type { InstallmentView } from "./installment-view";

export class Installment extends Entity {
  number = 0;
  cents = 0;
  #currency = "BOB";

  static override DEFAULT_GET_ID() {
    return "number" satisfies keyof Installment;
  }
  amount() {
    return `${this.#currency} ${(this.cents / 100).toFixed(2)}`;
  }
}
class RenameInstallment extends Command<Installment> {
  constructor(
    readonly uuid: string,
    readonly version: number,
    readonly concept: string,
  ) {
    super();
  }
}

/** Once per host, after bootstrap. The editable concept is independent of the ORM object. */
export function createInstallments() {
  const repository = sqliteDocuments(Installment, "example_installments");
  const installmentsBoundedContext = new BoundedContext("installments");
  installmentsBoundedContext.feature(RenameInstallment)(
    class Rename extends Feature<RenameInstallment, Installment> {
      async execute({ uuid, version, concept }: RenameInstallment) {
        const row = await repository.get(uuid);
        if (!row) throw new AggregateNotFound("Cuota inexistente.");
        if (row.version !== version) throw new StaleAggregate("La cuota cambió.");
        row.name = concept.trim();
        await repository.save(row);
        return row;
      }
    },
  );
  const records = localRecords(Installment, {
    bus: installmentsBoundedContext,
    key: (row) => row.number,
    draft: (row) => ({ concept: row.name ?? "" }),
    save: (row, draft) => new RenameInstallment(row.uuid, row.version, draft.concept),
  });
  return {
    records,
    source: records.list(),
    repository,
    model: (row) => ({ id: records.key(row), concept: row.name ?? "", amount: row.amount() }),
    byConcept(concept?: string) {
      const query = criteria<Installment>().order("name", "number");
      return concept === undefined ? query : query.selection(["name", "=", concept]);
    },
  } satisfies InstallmentView<Installment, number> & { repository: typeof repository };
}
