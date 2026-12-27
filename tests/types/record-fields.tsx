import type { BoundedContext } from "@sincpro/client-framework";
import { operation } from "@sincpro/client-framework";
import {
  localOperation,
  recordAction,
  type RecordSession,
  type RecordView,
} from "@sincpro/mobile/records";
import { testContext } from "@sincpro/mobile/testing";
import { RecordScreen, type RecordScreenProps } from "@sincpro/mobile/ui/records";

type Customer = { id: string };
type Draft = {
  name: string;
  address?: { city: string };
  lines: readonly { qty: number }[];
  born: Date;
};
declare const session: RecordSession<Customer, string, Draft>;
const sections: RecordScreenProps<Customer, string, Draft>["sections"] = [
  {
    id: "details",
    title: "Datos",
    fields: [
      "name",
      "address.city",
      "lines",
      "lines.0.qty",
      // @ts-expect-error A misspelling must fail even before a screen is mounted.
      "naem",
      // @ts-expect-error A nested key is checked.
      "address.citty",
      // @ts-expect-error Rows have numeric indices.
      "lines.qty",
      // @ts-expect-error Array methods aren't editable fields.
      "lines.map",
      // @ts-expect-error Dates are leaves.
      "born.getTime",
    ],
    render: ({ error, change }) => {
      change({ name: "Ana" });
      error("lines.3.qty");
      // @ts-expect-error The error lookup follows the draft too.
      error("lines.3.quantity");
      return null;
    },
  },
];
export const typed = <RecordScreen sections={sections} session={session} title="Customer" />;
export const inferred = (
  <RecordScreen
    sections={[
      {
        id: "one",
        title: "Datos",
        // @ts-expect-error An inline section must not widen the draft inferred from session.
        fields: ["unknown"],
        render: () => null,
      },
    ]}
    session={session}
    title="Customer"
  />
);
declare const counterBoundedContext: BoundedContext<{ counter: number }>;
// @ts-expect-error The supplied port must exist in the declared dependency interface.
testContext(counterBoundedContext, { counetr: 1 });
declare const view: RecordView<Customer, string, Draft>;
recordAction(view, {
  id: "mail",
  label: "Enviar",
  // @ts-expect-error An action sees a Customer, never a field from another entity.
  run: (row) => row.invoiceId,
});
const approve = operation<{ id: string }, number>({
  identity: "billing.Approve",
  query: false,
  entities: ["Payment"],
  targets: { Payment: "id" },
  role: "command",
});
// @ts-expect-error Service and contract must agree on the result.
localOperation(approve, async (input) => input.id);
// @ts-expect-error This view uses string keys.
view.target(7);
