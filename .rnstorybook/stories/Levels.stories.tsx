import { defineMeta, field, type RecordOf } from "@sincpro/client-framework";
import {
  type Collection,
  GlobalContext,
  useAggregates,
  useCollection,
  useRecord,
  useSelection,
} from "@sincpro/client-framework/react";
import {
  defineCollection,
  defineEntity,
  defineRecord,
  installClientCopy,
  SPANISH_CLIENT_COPY_TU,
} from "@sincpro/client-framework/records";
import { installWebCrypto } from "@sincpro/mobile/infrastructure/web_crypto";
import {
  AggregatesScreen,
  CollectionList,
  RecordField,
  RecordForm,
} from "@sincpro/mobile/ui/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Display } from "@sincpro/mobile-ui/Display";
import { Form } from "@sincpro/mobile-ui/Form";
import { Typography } from "@sincpro/mobile-ui/Typography";
import type { Meta, StoryObj } from "@storybook/react-native";
import { type ReactNode, useState } from "react";
import { View } from "react-native";

/**
 * Muchos datos y uno solo, en un teléfono: cada pieza recibe lo que dibuja y no pregunta de dónde vino.
 * Son la misma colección y el mismo registro que recibe una pantalla de la web.
 */
installWebCrypto();
installClientCopy(SPANISH_CLIENT_COPY_TU);

// 1. Filas de la pantalla: sin entidad, sin estructura y sin servidor.

const LINES = [
  { id: 1, account: "Caja general", debit: 1160, credit: 0 },
  { id: 2, account: "Ventas", debit: 0, credit: 1000 },
  { id: 3, account: "Débito fiscal", debit: 0, credit: 160 },
];
type Line = (typeof LINES)[number];

/** Una lista con nombre propio: recibe una colección, sea de quien sea, y solo dice cómo se ve. */
function MoveLinesList({ lines }: { lines: Collection<Line> }) {
  return (
    <CollectionList collection={lines} search={false} title="Líneas del asiento">
      {(line) => (
        <Display.ListItem
          subtitle={line.debit > 0 ? "Debe" : "Haber"}
          title={line.account}
          trailing={<Typography.Text semibold>{line.debit || line.credit}</Typography.Text>}
        />
      )}
    </CollectionList>
  );
}

function RowsScreen() {
  return <MoveLinesList lines={useCollection(LINES, { paging: "more" })} />;
}

// 2. Una estructura, y quién responde por muchos y por uno. Con eso, la lista y la ficha salen solas.

const addressMeta = defineMeta({
  identity: "",
  fields: {
    street: field.text({ label: "Calle" }),
    notes: field.text({ label: "Referencias", widget: "textarea", nullable: true }),
  },
});
const orderMeta = defineMeta({
  aggregate: "Order",
  name: "Pedido",
  identity: "id",
  display: "number",
  search: ["number", "customer_id"],
  fields: {
    id: field.text({ readonly: true }),
    number: field.text({ label: "Número", readonly: true }),
    customer_id: {
      ...field.text({ label: "Cliente", required: true }),
      relation: "Customer",
    },
    state: field.choice(["draft", "confirmed", "delivered"], {
      label: "Estado",
      required: true,
      labels: { draft: "Borrador", confirmed: "Confirmado", delivered: "Entregado" },
    }),
    deliver_on: field.date({ label: "Entrega", nullable: true }),
    amount: field.number({ exact: true, label: "Importe", widget: "money" }),
    is_urgent: field.boolean({ label: "Urgente" }),
    reason: field.text({
      label: "Motivo de la urgencia",
      nullable: true,
      visibleWhen: ["is_urgent", "=", true],
      requiredWhen: ["is_urgent", "=", true],
    }),
    address: field.embedded(addressMeta, { label: "Dirección" }),
  },
});
type Order = RecordOf<typeof orderMeta>;

const CUSTOMERS = [
  { id: "c-1", name: "Ferretería Sur" },
  { id: "c-2", name: "Panadería Andina" },
  { id: "c-3", name: "Librería Central" },
  { id: "c-4", name: "Farmacia del Valle" },
];
const customers = defineCollection({
  name: "Customer",
  rows: CUSTOMERS,
  order: "name",
});

/** Un nombre para ellos: con él, todo campo que dice «Customer» se elige de esta colección. */
const customerEntity = defineEntity({
  boundedContext: "sales",
  name: "Customer",
  collection: customers,
});

function Screen({ children }: { children: ReactNode }) {
  return (
    <GlobalContext currency="BOB" entities={[customerEntity]} language="es">
      {children}
    </GlobalContext>
  );
}

const stored = new Map<string, Order>(
  Array.from({ length: 30 }, (_, index) => {
    const id = `o-${index + 1}`;
    const order: Order = {
      id,
      number: `P-${String(index + 1).padStart(4, "0")}`,
      customer_id: CUSTOMERS[index % CUSTOMERS.length].id,
      state: (["draft", "confirmed", "delivered"] as const)[index % 3],
      deliver_on: `2027-01-${String((index % 28) + 1).padStart(2, "0")}`,
      amount: `${(index + 1) * 35}.50`,
      is_urgent: false,
      reason: null,
      address: { street: `Av. Arce ${100 + index}`, notes: null },
    };
    return [id, order];
  }),
);
const orders = defineCollection<Order>({
  meta: orderMeta,
  name: "Order",
  order: "number",
  search: () => [...stored.values()],
});
const order = defineRecord({
  meta: orderMeta,
  name: "Order",
  get: (id) => stored.get(id),
  save: ({ id, values }) => {
    if (values.customer_id === "c-3") throw new CreditClosed();
    const next = { ...stored.get(id)!, ...values };
    stored.set(id, next);
    return next;
  },
  commands: {
    deliver: (one, { on }: { on: string }) => {
      stored.set(one.id, { ...one, state: "delivered", deliver_on: on });
      return `Recibo de ${one.number}`;
    },
  },
});

/** Lo que el negocio no permite, dicho con sus palabras. */
class CreditClosed extends Error {
  static readonly failureKind = "domain";
  constructor() {
    super("Librería Central tiene el crédito cerrado.");
  }
}

interface Opened {
  id: string;
  trail: readonly string[];
}

/** La lista de una colección y la ficha de uno: ninguna conoce a la otra, las une la pantalla. */
function OrdersScreen({
  form,
}: {
  form: (
    opened: Opened,
    path: { onBack: () => void; onMove: (id: string) => void },
  ) => ReactNode;
}) {
  const [opened, setOpened] = useState<Opened>();
  const collection = useCollection(orders, { paging: "more", pageSize: 12 });
  const selection = useSelection(collection);
  if (opened)
    return form(opened, {
      onBack: () => setOpened(undefined),
      onMove: (id) => setOpened({ ...opened, id }),
    });
  return (
    <CollectionList
      collection={collection}
      footer={
        selection.size ? (
          <Typography.Text>Elegidos · {selection.size}</Typography.Text>
        ) : undefined
      }
      onOpen={({ id }, trail) => setOpened({ id, trail })}
      selection={selection}
      title="Pedidos"
    >
      {(row, { open, selected, toggle }) => (
        <Display.ListItem
          leading={
            <Form.Checkbox
              accessibilityLabel={`Elegir ${row.number}`}
              isChecked={selected}
              onCheck={toggle}
            />
          }
          onPress={open}
          subtitle={CUSTOMERS.find(({ id }) => id === row.customer_id)?.name}
          title={row.number}
          trailing={<Typography.Text>Bs {row.amount}</Typography.Text>}
        />
      )}
    </CollectionList>
  );
}

/** Nada escrito: cada campo por lo que su estructura dice. */
function WholeForm({
  opened,
  ...path
}: {
  opened: Opened;
  onBack: () => void;
  onMove: (id: string) => void;
}) {
  return <RecordForm record={useRecord(order, opened.id)} trail={opened.trail} {...path} />;
}

/** Por partes: unas por el nombre de sus campos, otra dibujada por la pantalla. «Entregar» es lo que se
 *  puede hacer con el pedido, que ya sabe cuál es: al terminar se vuelve a leer, sin perder lo escrito. */
function FormByParts({
  opened,
  ...path
}: {
  opened: Opened;
  onBack: () => void;
  onMove: (id: string) => void;
}) {
  const record = useRecord(order, opened.id);
  const { deliver } = record.commands;
  return (
    <RecordForm
      actions={
        record.record?.state === "delivered" ? undefined : (
          <Actions.Button
            disabled={deliver.busy}
            onPress={() => void deliver.run({ on: "2027-01-02" })}
            title="Entregar"
            variant="link"
          />
        )
      }
      record={record}
      sections={[
        {
          id: "data",
          title: "Pedido",
          fields: ["customer_id", "state", "is_urgent", "reason"],
        },
        { id: "delivery", title: "Entrega", fields: ["deliver_on", "address"] },
        {
          id: "amount",
          title: "Cobro",
          fields: ["amount"],
          render: ({ draft }) => (
            <View className="gap-3">
              <Typography.Text variant="title">Bs {draft.amount}</Typography.Text>
              <RecordField name="amount" record={record} />
            </View>
          ),
        },
      ]}
      title={record.record?.number ?? "Pedido"}
      trail={opened.trail}
      {...path}
    />
  );
}

// 3. Las mismas piezas dentro de otra pantalla: la lista es una parte de la ficha.

const ORDER_LINES = [
  { id: 1, product: "Cemento", units: 12 },
  { id: 2, product: "Clavos", units: 300 },
  { id: 3, product: "Pintura blanca", units: 4 },
  { id: 4, product: "Brocha", units: 2 },
];
type OrderLine = (typeof ORDER_LINES)[number];

/** Las líneas de un pedido, donde se las ponga. */
function OrderLines({ lines, title }: { lines: Collection<OrderLine>; title?: string }) {
  return (
    <CollectionList collection={lines} embedded title={title}>
      {({ product, units }) => <Display.ListItem title={product} value={String(units)} />}
    </CollectionList>
  );
}

const useOrderLines = () => useCollection(ORDER_LINES, { paging: "more", pageSize: 3 });

function OrderWithLines() {
  const lines = useOrderLines();
  return (
    <RecordForm
      onBack={() => undefined}
      record={useRecord(order, "o-2")}
      sections={[
        { id: "data", title: "Pedido", fields: ["customer_id", "state", "deliver_on"] },
        { id: "lines", title: "Líneas", render: () => <OrderLines lines={lines} /> },
      ]}
    />
  );
}

// 4. Varios registros en una pantalla, cada uno de donde esté, con un solo guardado.

const contactMeta = defineMeta({
  aggregate: "Customer",
  name: "Cliente",
  identity: "id",
  display: "name",
  fields: {
    id: field.text({ readonly: true }),
    name: field.text({ label: "Nombre", required: true }),
    phone: field.text({ label: "Teléfono", required: true }),
  },
});
type Contact = RecordOf<typeof contactMeta>;
const contacts = new Map<string, Contact>(
  CUSTOMERS.map((one, index) => [one.id, { ...one, phone: `7000000${index}` }]),
);
const contact = defineRecord({
  meta: contactMeta,
  name: "Contact",
  get: (id) => contacts.get(id),
  save: ({ id, values }) => {
    if (values.phone?.startsWith("0")) throw new PhoneTaken();
    contacts.set(id, { ...contacts.get(id)!, ...values });
  },
});
class PhoneTaken extends Error {
  static readonly failureKind = "domain";
  constructor() {
    super("Ese teléfono ya es de otro cliente.");
  }
}

/** El pedido, su cliente y sus líneas. El cliente se lee cuando el pedido dice cuál es. */
function OrderFollowUp() {
  const aggregates = useAggregates({
    order: { record: order, opened: "o-4" },
    customer: {
      record: contact,
      opened: ({ order }) => order.record?.customer_id,
    },
  });
  const { records } = aggregates;
  const lines = useOrderLines();
  return (
    <AggregatesScreen
      aggregates={aggregates}
      onBack={() => undefined}
      title={records.order.record?.number}
    >
      <RecordForm
        embedded
        record={records.order}
        sections={[{ id: "data", title: "Datos", fields: ["state", "amount"] }]}
        title="Pedido"
      />
      <RecordForm embedded record={records.customer} title="Cliente" />
      <OrderLines lines={lines} title="Líneas" />
    </AggregatesScreen>
  );
}

const meta = {
  title: "Framework/Muchos y uno",
  parameters: { layout: "fullscreen", ownsScroll: true, ownsTopInset: true },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const FilasDeLaPantalla: Story = {
  render: () => (
    <Screen>
      <RowsScreen />
    </Screen>
  ),
};
export const PorSuEstructura: Story = {
  render: () => (
    <Screen>
      <OrdersScreen form={(opened, path) => <WholeForm opened={opened} {...path} />} />
    </Screen>
  ),
};
export const PorPartes: Story = {
  render: () => (
    <Screen>
      <OrdersScreen form={(opened, path) => <FormByParts opened={opened} {...path} />} />
    </Screen>
  ),
};
export const LineasEnLaFicha: Story = {
  render: () => (
    <Screen>
      <OrderWithLines />
    </Screen>
  ),
};
export const VariosEnUnaPantalla: Story = {
  render: () => (
    <Screen>
      <OrderFollowUp />
    </Screen>
  ),
};
