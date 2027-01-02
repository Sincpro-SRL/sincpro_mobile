import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { defineMeta, field, type RecordOf, TransportError } from "@sincpro/client-framework";
import {
  GlobalContext,
  useAggregates,
  useCollection,
  useRecord,
} from "@sincpro/client-framework/react";
import {
  defineRecord,
  installClientCopy,
  SPANISH_CLIENT_COPY_TU,
} from "@sincpro/client-framework/records";
import { readProblem } from "@sincpro/criteria";
import { AggregatesScreen, CollectionList, RecordForm } from "@sincpro/mobile/ui/records";
import { Display } from "@sincpro/mobile-ui/Display";
import { parseHTML } from "linkedom";
import { act, type ComponentProps, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";

import { onScreen } from "../__stubs__/design-system.cjs";

/**
 * A record and a list written inside another screen, drawn with the design system standing in: what each
 * piece of it is handed is what a person would see and press.
 */
const { window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window,
  document: window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const orderMeta = defineMeta({
  aggregate: "Order",
  name: "Pedido",
  identity: "id",
  display: "number",
  fields: {
    id: field.text({ readonly: true }),
    number: field.text({ label: "Número", readonly: true }),
    customer: field.text({ label: "Cliente", required: true }),
    receipt_id: field.text({ readonly: true, nullable: true }),
  },
});
const receiptMeta = defineMeta({
  aggregate: "Receipt",
  name: "Recibo",
  identity: "id",
  display: "number",
  fields: {
    id: field.text({ readonly: true }),
    number: field.text({ label: "Número", readonly: true }),
    paid_by: field.text({ label: "Pagador", required: true }),
  },
});
const deliveryMeta = defineMeta({
  aggregate: "Delivery",
  name: "Entrega",
  identity: "id",
  fields: {
    id: field.text({ readonly: true }),
    street: field.text({ label: "Calle", required: true }),
    driver: field.text({ label: "Chofer" }),
  },
});
type Order = RecordOf<typeof orderMeta>;
type Receipt = RecordOf<typeof receiptMeta>;
type Delivery = RecordOf<typeof deliveryMeta>;

/** What the business does not allow, in its own words. */
class BoxClosed extends Error {
  static readonly failureKind = "domain";
}

let orders: Map<string, Order>;
let receipts: Map<string, Receipt>;
let delivery: Delivery;
/** What was stored, in its order. */
let stored: string[];
// The language of whoever holds the phone, as an application installs it once.
installClientCopy(SPANISH_CLIENT_COPY_TU);

beforeEach(() => {
  orders = new Map([
    ["o-1", { id: "o-1", number: "P-0001", customer: "Ana", receipt_id: "r-1" }],
    ["o-2", { id: "o-2", number: "P-0002", customer: "Luz", receipt_id: null }],
  ]);
  receipts = new Map([
    ["r-1", { id: "r-1", number: "R-0001", paid_by: "Ana" }],
    ["r-2", { id: "r-2", number: "R-0002", paid_by: "Luz" }],
  ]);
  delivery = { id: "d-1", street: "Arce 100", driver: "Leo" };
  stored = [];
});

const orderRecord = defineRecord({
  meta: orderMeta,
  name: "Order",
  get: (id) => orders.get(id),
  save: ({ id, values }) => {
    orders.set(id, { ...orders.get(id)!, ...values });
    stored.push(id);
  },
});
const receiptRecord = defineRecord({
  meta: receiptMeta,
  name: "Receipt",
  get: (id) => receipts.get(id),
  save: ({ id, values }) => {
    if (values.paid_by === "Nobody") throw new BoxClosed("La caja está cerrada.");
    receipts.set(id, { ...receipts.get(id)!, ...values });
    stored.push(id);
  },
});

const deliveryRecord = defineRecord({
  meta: deliveryMeta,
  name: "Delivery",
  get: () => delivery,
  save: ({ id, values }) => {
    if (values.street === "Far away")
      throw new TransportError(
        "/deliveries",
        422,
        readProblem({
          kind: "invalid",
          reason: "INVALID_REQUEST",
          errors: [
            { pointer: "#/street", detail: "Fuera de la zona." },
            { pointer: "#/driver", detail: "No llega hasta allá." },
          ],
        }),
      );
    delivery = { ...delivery, ...values };
    stored.push(id);
  },
});

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** A screen on the phone, and a gesture with what follows it. */
async function draw(screen: FunctionComponent) {
  const root = createRoot(document.createElement("div"));
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  const inSpanish = { language: "es" } as ComponentProps<typeof GlobalContext>;
  await act(async () => {
    root.render(createElement(GlobalContext, inSpanish, createElement(screen)));
  });
  await settle();
  closing.push(() => act(async () => root.unmount()));
  return async (gesture: () => unknown) => {
    await act(async () => {
      await gesture();
    });
    await settle();
  };
}

const only = (piece: string) => {
  const found = onScreen(piece);
  assert.equal(found.length, 1, `${found.length} of ${piece} on screen`);
  return found[0];
};
const titlesOf = (piece: string) => onScreen(piece).map(({ title }) => title);
/** What is written on the control of a field. */
const control = (label: string) => {
  const found = onScreen("Form.Input").find((one) => one.label === label);
  assert.ok(found, `no control of ${label} on screen`);
  return found;
};
const write = (label: string, text: string) => control(label).onChangeText(text);

test("the lines of an order are a part of its form: the same list, and what follows is asked for", async () => {
  const lines = ["Bread", "Milk", "Salt"].map((product, index) => ({
    id: index + 1,
    name: product,
  }));
  function OrderForm() {
    const order = useRecord(orderRecord, "o-1");
    const collection = useCollection(lines, { paging: "more", pageSize: 2 });
    return createElement(RecordForm<Order>, {
      record: order,
      onBack: () => undefined,
      sections: [
        { id: "data", title: "Datos", fields: ["customer"] },
        {
          id: "lines",
          title: "Líneas",
          render: () =>
            createElement(CollectionList<(typeof lines)[number]>, {
              collection,
              embedded: true,
            }),
        },
      ],
    });
  }
  const after = await draw(OrderForm);
  // One screen, the order's: the list brings no other.
  assert.equal(only("FormViewV2.Root").name, "P-0001");
  assert.deepEqual(onScreen("ListViewV2.Root"), []);
  assert.deepEqual(titlesOf("Display.ListItem"), ["Bread", "Milk"]);
  assert.equal(only("Actions.Button").title, "Ver más");
  await after(() => only("Actions.Button").onPress());
  assert.deepEqual(titlesOf("Display.ListItem"), ["Bread", "Milk", "Salt"]);
  assert.deepEqual(onScreen("Actions.Button"), []);
});

test("a list inside a screen says that it has none, and where all of them are", async () => {
  const opened: string[] = [];
  function Lists() {
    const none = useCollection([] as Receipt[], { meta: receiptMeta, paging: "more" });
    const some = useCollection([...receipts.values()], {
      meta: receiptMeta,
      paging: "more",
      pageSize: 1,
    });
    return [
      createElement(CollectionList<Receipt>, {
        key: "none",
        collection: none,
        embedded: true,
        emptyLabel: "Sin recibos",
      }),
      createElement(CollectionList<Receipt>, {
        key: "some",
        collection: some,
        embedded: true,
        title: "Recibos",
        onOpen: (receipt, trail) => opened.push(receipt.number, ...trail),
        onSeeAll: () => opened.push("all"),
      }),
    ];
  }
  const after = await draw(Lists);
  assert.equal(only("Typography.Text").children, "Sin recibos");
  assert.equal(only("FormViewV2.Content.Group").title, "Recibos");
  await after(() => only("Display.ListItem").onPress());
  assert.equal(only("Actions.Button").title, "Ver todos");
  await after(() => only("Actions.Button").onPress());
  assert.deepEqual(opened, ["R-0001", "r-1", "all"]);
});

test("a record inside the form of another stores itself, and that form asks about it before leaving", async () => {
  let left = 0;
  function OrderForm() {
    return createElement(RecordForm<Order>, {
      record: useRecord(orderRecord, "o-1"),
      onBack: () => (left += 1),
      sections: [
        {
          id: "receipt",
          title: "Recibo",
          render: () => createElement(ReceiptPart),
        },
      ],
    });
  }
  function ReceiptPart() {
    return createElement(RecordForm<Receipt>, {
      record: useRecord(receiptRecord, "r-1"),
      embedded: true,
    });
  }
  const after = await draw(OrderForm);
  assert.deepEqual(onScreen("Form.DirtyActions"), []);
  await after(() => write("Pagador", "Eva"));
  assert.equal(only("Form.DirtyActions").saveLabel, "Guardar Recibo R-0001");

  // The order holds nothing typed, and its receipt does.
  await after(() => only("FormViewV2.Root").onBack());
  assert.equal(left, 0);
  assert.equal(asked()?.message, "Falta guardar: Recibo R-0001");
  assert.deepEqual(
    asked()?.actions.map(({ label, disabled }: { label: string; disabled?: boolean }) => [
      label,
      disabled === true,
    ]),
    [
      ["Guardar y continuar", true],
      ["Descartar y continuar", false],
    ],
  );
  await after(() => asked()!.onClosed());
  assert.equal(asked(), undefined);

  await after(() => only("Form.DirtyActions").onSave());
  assert.deepEqual(stored, ["r-1"]);
  await after(() => only("FormViewV2.Root").onBack());
  assert.equal(left, 1);
});

/** An order, its receipt if it has one, and a delivery that a part of the screen reads by itself. */
function followUp(opened: string, leave: () => void = () => undefined) {
  function DeliveryPart() {
    return createElement(RecordForm<Delivery>, {
      record: useRecord(deliveryRecord, "d-1"),
      embedded: true,
      title: "Entrega",
      sections: [{ id: "where", title: "Entrega", fields: ["street"] }],
    });
  }
  return function FollowUp() {
    const aggregates = useAggregates({
      order: { record: orderRecord, opened },
      receipt: { record: receiptRecord, opened: ({ order }) => order.record?.receipt_id },
    });
    const { order, receipt } = aggregates.records;
    return createElement(
      AggregatesScreen,
      { aggregates, title: order.record?.number, onBack: leave },
      createElement(RecordForm<Order>, { key: "order", record: order, embedded: true }),
      createElement(RecordForm<Receipt>, {
        key: "receipt",
        record: receipt,
        embedded: true,
        absent: createElement(Display.ListItem, { title: "Sin recibo" }),
      }),
      createElement(DeliveryPart, { key: "delivery" }),
    );
  };
}
/** What was asked before leaving, while it is asked. */
const asked = () => onScreen("Dialog.ActionSheet").find(({ visible }) => visible);

test("several records on one screen: one save for all, and it says whose is what is missing", async () => {
  let left = 0;
  const after = await draw(followUp("o-1", () => (left += 1)));
  assert.equal(only("FormViewV2.Root").name, "P-0001");
  assert.deepEqual(titlesOf("FormViewV2.Content.Group"), [
    "Pedido P-0001",
    "Recibo R-0001",
    "Entrega",
  ]);
  // One that a part of it read by itself is stored with the others: there is one bar, and each once.
  const save = () => only("Form.DirtyActions");
  await after(() => write("Calle", "Sucre 20"));
  await after(() => write("Cliente", "Eva"));
  await after(() => save().onSave());
  assert.deepEqual(stored, ["o-1", "d-1"]);
  assert.deepEqual(onScreen("Form.DirtyActions"), []);

  await after(() => write("Cliente", "Rita"));
  await after(() => write("Pagador", ""));
  assert.equal(save().blocked, "Falta: Pagador (Recibo R-0001)");
  await after(() => save().onSave());
  assert.equal(stored.length, 2);

  // Refused, what was stored before it is stored, and it says which one was not and why.
  await after(() => write("Pagador", "Nobody"));
  await after(() => save().onSave());
  assert.deepEqual(stored.slice(2), ["o-1"]);
  assert.equal(
    save().error,
    "Se guardó: Pedido P-0001. No se guardó: Recibo R-0001. La caja está cerrada.",
  );

  // Going back asks; stored first, it leaves once everything is.
  await after(() => write("Pagador", "Eva"));
  await after(() => only("FormViewV2.Root").onBack());
  assert.equal(asked()?.title, "Cambios sin guardar");
  assert.equal(left, 0);
  await after(() => {
    asked()!.actions[0].onPress();
    asked()!.onClosed();
  });
  assert.deepEqual(stored.slice(3), ["r-1"]);
  assert.equal(left, 1);
});

test("one that could not be stored first keeps them there, and the next save does not take them out", async () => {
  let left = 0;
  const after = await draw(followUp("o-1", () => (left += 1)));
  await after(() => write("Pagador", "Nobody"));
  await after(() => only("FormViewV2.Root").onBack());
  await after(() => {
    asked()!.actions[0].onPress();
    asked()!.onClosed();
  });
  assert.equal(
    only("Form.DirtyActions").error,
    "No se guardó: Recibo R-0001. La caja está cerrada.",
  );
  await after(() => write("Pagador", "Eva"));
  await after(() => only("Form.DirtyActions").onSave());
  assert.deepEqual(stored, ["r-1"]);
  assert.equal(left, 0);
});

test("a form drawn over a screen of several is on its own: what is inside it is not stored with them", async () => {
  function ReceiptPart() {
    return createElement(RecordForm<Receipt>, {
      record: useRecord(receiptRecord, "r-2"),
      embedded: true,
    });
  }
  function OrderForm() {
    return createElement(RecordForm<Order>, {
      record: useRecord(orderRecord, "o-2"),
      onBack: () => undefined,
      sections: [
        { id: "receipt", title: "Recibo", render: () => createElement(ReceiptPart) },
      ],
    });
  }
  function FollowUp() {
    const aggregates = useAggregates({ order: { record: orderRecord, opened: "o-1" } });
    return createElement(
      AggregatesScreen,
      { aggregates, title: "Seguimiento" },
      createElement(OrderForm),
    );
  }
  const after = await draw(FollowUp);
  await after(() => write("Pagador", "Eva"));
  assert.equal(only("Form.DirtyActions").saveLabel, "Guardar Recibo R-0002");
  await after(() => only("Form.DirtyActions").onSave());
  assert.deepEqual(stored, ["r-2"]);
});

test("there is none: the screen says so in its place, and never draws the form of a new one", async () => {
  await draw(followUp("o-2"));
  assert.deepEqual(titlesOf("FormViewV2.Content.Group"), ["Pedido P-0002", "Entrega"]);
  assert.deepEqual(titlesOf("Display.ListItem"), ["Sin recibo"]);
});

test("what was refused of a field that is not on screen is said in its part", async () => {
  function DeliveryForm() {
    return createElement(RecordForm<Delivery>, {
      record: useRecord(deliveryRecord, "d-1"),
      embedded: true,
      sections: [{ id: "where", title: "Entrega", fields: ["street"] }],
    });
  }
  const after = await draw(DeliveryForm);
  await after(() => write("Calle", "Far away"));
  await after(() => only("Form.DirtyActions").onSave());
  assert.equal(control("Calle").error, "Fuera de la zona.");
  assert.equal(only("Feedback.Banner").message, "Chofer: No llega hasta allá.");
});
