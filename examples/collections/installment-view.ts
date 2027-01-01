import type { Resource } from "@sincpro/criteria";
import type { RecordEditor, RecordKey } from "@sincpro/mobile/records";

export type InstallmentDraft = { concept: string };
export interface InstallmentRows<Row extends object, Key extends RecordKey> {
  source: Resource<Row>;
  records: { key: (row: Row) => Key };
  concept(row: Row): string;
  amount(row: Row): string;
}
export interface InstallmentView<
  Row extends object,
  Key extends RecordKey,
> extends InstallmentRows<Row, Key> {
  records: RecordEditor<Row, Key, InstallmentDraft>;
}
