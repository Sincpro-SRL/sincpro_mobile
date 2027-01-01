import type { CriteriaFor } from "@sincpro/criteria";
import { type RecordKey, type RecordSession } from "@sincpro/mobile/records";
import {
  RecordList,
  RecordScreen,
  type RecordScreenProps,
  useListing,
} from "@sincpro/mobile/ui/records";
import { Form } from "@sincpro/mobile-ui/Form";
import { Pressable } from "@sincpro/mobile-ui/primitives/Pressable";
import { Typography } from "@sincpro/mobile-ui/Typography";

import type { InstallmentDraft, InstallmentModel, InstallmentRows } from "./installment-view";

export function InstallmentList<Row extends object, Key extends RecordKey>({
  view,
  onOpen,
  onBack,
  asked,
}: {
  view: InstallmentRows<Row, Key>;
  asked?: CriteriaFor<NoInfer<Row>>;
  onOpen: (id: Key, trail: readonly Key[]) => void;
  onBack: () => void;
}) {
  const listing = useListing(
    view.source,
    view.records.key,
    asked ?? { pagination: { limit: 20 } },
  );
  return (
    <RecordList listing={listing} name="Cuotas" onBack={onBack} onOpen={onOpen}>
      {(row, { open }) => {
        const { concept, amount } = view.model(row);
        return (
          <Pressable accessibilityRole="button" className="px-4 py-3" onPress={open}>
            <Typography.Text>
              {concept} · {amount}
            </Typography.Text>
          </Pressable>
        );
      }}
    </RecordList>
  );
}

export function InstallmentForm<Row extends object, Key extends RecordKey>({
  session,
  model,
}: {
  session: RecordSession<Row, Key, InstallmentDraft>;
  model: (row: Row) => InstallmentModel<Key>;
}) {
  const sections = [
    {
      id: "installment",
      title: "Cuota",
      fields: ["concept"],
      render: ({ record, draft, change, disabled, error }) => (
        <>
          <Typography.Text>{model(record).amount}</Typography.Text>
          <Form.Input
            editable={!disabled}
            error={error("concept")}
            label="Concepto"
            onChangeText={(concept) => change({ concept })}
            value={draft.concept}
          />
        </>
      ),
    },
  ] satisfies RecordScreenProps<Row, Key, InstallmentDraft>["sections"];
  return <RecordScreen sections={sections} session={session} title="Cuota" />;
}
