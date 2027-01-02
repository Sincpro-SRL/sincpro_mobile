import { type Aggregates, AggregatesProvider } from "@sincpro/client-framework/react";
import { Form } from "@sincpro/mobile-ui/Form";
import { FormViewV2 } from "@sincpro/mobile-ui/views/FormViewV2";
import type { ReactNode } from "react";
import { Keyboard, View } from "react-native";

import { useAggregatesForm } from "./aggregates";
import { RecordForm } from "./RecordForm";
import { UnsavedSheet } from "./UnsavedSheet";

export interface AggregatesScreenProps {
  /** The records, governed together: `useAggregates({ … })` of client-framework. */
  aggregates: Aggregates;
  /** What the screen is called: none of its records is its owner, so nobody else says it. Nothing while
   *  it is not known. */
  title: string | null | undefined;
  /** The way back. What was typed in any of them is asked about before leaving. */
  onBack?: () => void;
  actions?: ReactNode;
  /** What it holds. Without it, a form of each of its records, in the order they were declared. */
  children?: ReactNode;
}

/**
 * Several records on one screen of the phone, and none of them its owner: a sale, its invoice and its
 * deliveries. It is handed the aggregates of client-framework — the very ones a screen of the web is
 * handed —: which are read, which one hangs off another and in which order they are stored is theirs.
 *
 *     const aggregates = useAggregates({ sale: { … }, invoice: { … } });
 *     const { sale, invoice } = aggregates.records;
 *     <AggregatesScreen aggregates={aggregates} title={sale.record?.number} onBack={close}>
 *       <RecordForm record={sale} embedded title="Venta" />
 *       <RecordForm record={invoice} embedded title="Factura" absent={<NotInvoicedYet />} />
 *       <CollectionList collection={deliveries} embedded title="Entregas" />
 *     </AggregatesScreen>
 *
 * It has one save for all of them, and it says whose is what is missing or was refused. A record that a
 * part of it read by itself is stored with the others while it is on screen.
 */
export function AggregatesScreen({
  aggregates,
  title,
  onBack,
  actions,
  children,
}: AggregatesScreenProps) {
  const { shown, gestures } = useAggregatesForm(aggregates, { onBack });
  const { leave } = gestures;
  const records = Object.entries(aggregates.records);
  return (
    <AggregatesProvider aggregates={aggregates}>
      <FormViewV2.Root
        item={aggregates}
        name={title ?? ""}
        onBack={
          leave
            ? () => {
                Keyboard.dismiss();
                leave();
              }
            : undefined
        }
      >
        <FormViewV2.Header actions={actions} />
        <FormViewV2.Content withMargin>
          <View className="gap-3 pt-4">
            {children ??
              records.map(([name, record]) => (
                <RecordForm embedded key={name} record={record} />
              ))}
          </View>
        </FormViewV2.Content>
        {shown.dirty ? (
          <FormViewV2.Footer>
            <Form.DirtyActions
              blocked={shown.blocked}
              error={shown.blocked ? undefined : shown.why}
              onDiscard={gestures.discard}
              onSave={() => {
                Keyboard.dismiss();
                void gestures.save();
              }}
              saving={shown.saving}
            />
          </FormViewV2.Footer>
        ) : null}
        <UnsavedSheet
          asks={shown.asks}
          blocked={shown.blocked}
          busy={shown.saving}
          cancel={gestures.cancel}
          resolve={gestures.resolve}
        />
      </FormViewV2.Root>
    </AggregatesProvider>
  );
}
