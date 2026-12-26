import { criteria } from "@sincpro/criteria";
import { RecordSession } from "@sincpro/mobile/records";
import {
  RecordList,
  RecordScreen,
  type RecordScreenProps,
  useListing,
} from "@sincpro/mobile/ui/records";
import { Form } from "@sincpro/mobile-ui/Form";
import { Pressable } from "@sincpro/mobile-ui/primitives/Pressable";
import { Typography } from "@sincpro/mobile-ui/Typography";
import { useState } from "react";

import type { Customer } from "./domain/customer";
import type { CustomersModule } from "./module";
import type { CustomerDraft } from "./records";

export type CustomerEditor = RecordSession<Customer, string, CustomerDraft>;
export const sections = [
  {
    id: "details",
    title: "Datos",
    fields: ["name"],
    render: ({ draft, change, disabled, error }) => (
      <Form.Input
        editable={!disabled}
        error={error("name")}
        label="Nombre"
        onChangeText={(name) => change({ name })}
        value={draft.name}
      />
    ),
  },
] satisfies RecordScreenProps<Customer, string, CustomerDraft>["sections"];

export function Customers({
  module,
  onBack,
}: {
  module: CustomersModule;
  onBack: () => void;
}) {
  const [editor, setEditor] = useState<CustomerEditor>();
  const [text, setText] = useState("");
  const asked = criteria<Customer>().order("name").limit(20);
  const listing = useListing(
    module.source,
    module.records.key,
    text ? asked.selection(["name", "like", text]) : asked,
  );
  if (editor) return <RecordScreen sections={sections} session={editor} title="Cliente" />;
  return (
    <RecordList
      listing={listing}
      name="Clientes"
      onBack={onBack}
      onOpen={(id, trail) => {
        const session = new RecordSession(module.records, trail, () => {
          setEditor(undefined);
          void listing.reload();
        });
        setEditor(session);
        void session.open(id);
      }}
      onSearch={setText}
      searchQuery={text}
    >
      {(customer, { open }) => (
        <Pressable accessibilityRole="button" className="px-4 py-3" onPress={open}>
          <Typography.Text>{customer.name}</Typography.Text>
        </Pressable>
      )}
    </RecordList>
  );
}
