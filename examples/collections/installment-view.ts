import type { CriteriaBuilder, Resource } from "@sincpro/criteria";
import type { RecordEditor, RecordKey } from "@sincpro/mobile/records";

/** The frontend reads this model. The session retains the original row for editing. */
export interface InstallmentModel<Key extends RecordKey> {
  readonly id: Key;
  readonly concept: string;
  readonly amount: string;
}

export type InstallmentDraft = { concept: InstallmentModel<RecordKey>["concept"] };
export interface InstallmentRows<Row extends object, Key extends RecordKey> {
  source: Resource<Row>;
  records: { key: (row: Row) => Key };
  model(row: Row): InstallmentModel<Key>;
  byConcept(concept?: string): CriteriaBuilder<Row>;
}
export interface InstallmentView<
  Row extends object,
  Key extends RecordKey,
> extends InstallmentRows<Row, Key> {
  records: RecordEditor<Row, Key, InstallmentDraft>;
}
