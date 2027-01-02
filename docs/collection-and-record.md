# Muchos y uno

Una lista y una ficha que no saben de dónde vienen los datos. Reciben **la misma colección y el mismo registro**
que una pantalla de la web: de las tablas del teléfono, de un servicio, de un archivo, o filas que la pantalla ya
tiene. Lo que cambia entre una plataforma y otra es quién responde y cómo se ve, nunca lo que se puede hacer.

## El problema

Un vendedor trabaja sin señal con las tablas de su teléfono y su supervisor mira los mismos pedidos en la web. Cada
pantalla vuelve a escribir la página que sigue, la búsqueda, lo que falta completar, el conflicto cuando otro guardó
antes y qué pasa con lo escrito al volver atrás. Y cuando la pantalla quedó atada a su base de datos, las líneas de un
asiento que ya están en la mano no se pueden dibujar con la misma lista.

## El concepto

- **Niveles.** Una estructura, quién responde por ella, y quién la dibuja son tres cosas. Cada una se usa sola y se
  apoya en la interfaz pública de la de abajo.
- **[Puertos y adaptadores](https://alistair.cockburn.us/hexagonal-architecture/).** El ORM del teléfono y el servicio
  de la web son dos adaptadores del mismo puerto. La arquitectura de cada aplicación sigue siendo la suya.
- **[Metadatos](https://martinfowler.com/eaaCatalog/metadataMapping.html).** Lo que una ficha hace sola sale de lo que
  la estructura dice: qué es obligatorio, cuándo se muestra, qué valores admite.

## Cómo lo resuelve la industria

| Enfoque                                                                                                              | Cómo                                         | Costo                                                                                |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------ |
| La pantalla observa su base ([WatermelonDB](https://watermelondb.dev/docs/Components), Realm)                        | El componente se suscribe a una consulta     | Inmediato; esa pantalla solo dibuja esa base                                         |
| Una caché de lo que se pidió ([TanStack Query](https://tanstack.com/query/latest/docs/framework/react/react-native)) | `useQuery` y una lista propia                | Cualquier fuente; la página, la búsqueda, la ficha y el conflicto se escriben a mano |
| Todo por metadatos (Odoo, Frappe)                                                                                    | El servidor describe y el cliente dibuja     | Nada que escribir; nada que hacer cuando se quiere otra cosa                         |
| Sincpro                                                                                                              | Se define quién responde, y se dibuja aparte | El mapeo se escribe, en diez líneas a la vista                                       |

## Cómo lo hace Sincpro, y por qué

| Nivel      | Qué dice                                                   | Con qué                                                                       |
| ---------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Estructura | Qué es un dato: sus campos, sus palabras, qué es exigido   | `defineMeta`, o `metaOf(Ticket)` de una entidad del teléfono                  |
| Muchos     | Quién los busca. Página, orden, búsqueda, selección        | `defineCollection` y `useCollection`                                          |
| Uno        | Quién lo lee y lo guarda. Edición, lo que falta, conflicto | `defineRecord` y `useRecord`                                                  |
| Cómo se ve | El dibujo en un teléfono                                   | `CollectionList`, `RecordForm`, `RecordField` de `@sincpro/mobile/ui/records` |
| Un nombre  | Que un campo que apunta a «Customer» sepa de dónde elegir  | `defineEntity`, declarada en `GlobalContext`                                  |

Los tres primeros y el último son de `@sincpro/client-framework`, y los mismos de la web.

- **Cada nivel se usa solo.** Una lista no necesita entidad, ni nombre, ni estructura escrita.
- **El mapeo está a la vista.** Una función por cada gesto, que ejecuta el caso de uso de siempre. Ninguna pieza abre un
  repositorio por su cuenta.
- **Uno y muchos no se mezclan.** La lista entrega el registro que se tocó y la ficha recibe uno. Las une la pantalla.
- **Cada pieza es una pantalla o una parte de otra.** La misma lista sirve sola y dentro de una ficha (`embedded`).

### Filas que la pantalla ya tiene

Sin entidad, sin estructura y sin servidor. Salen en el orden en que se dieron.

```tsx
import { type Collection, useCollection } from "@sincpro/client-framework/react";
import { CollectionList } from "@sincpro/mobile/ui/records";
import { Display } from "@sincpro/mobile-ui/Display";

type MoveLine = { account: string; amount: number };

/** Una lista con nombre propio: recibe una colección, sea de quien sea, y solo dice cómo se ve. */
function MoveLinesList({ lines }: { lines: Collection<MoveLine> }) {
  return (
    <CollectionList collection={lines} title="Líneas del asiento">
      {(line) => <Display.ListItem title={line.account} value={String(line.amount)} />}
    </CollectionList>
  );
}

/** El asiento ya trae sus líneas: no hay a quién pedirlas. */
export function MoveScreen({ lines }: { lines: readonly MoveLine[] }) {
  return <MoveLinesList lines={useCollection(lines, { paging: "more" })} />;
}
```

La lista de un teléfono crece mientras se baja, así que su colección se abre con `paging: "more"`.

### Las tablas del teléfono, por sus casos de uso

Lo que la aplicación ya tiene es su entidad y los casos de uso que la cambian, cada uno con su `Feature`:

```ts
import { BoundedContext, Command } from "@sincpro/client-framework";
import type { Selection } from "@sincpro/client-framework/records";
import { Entity } from "@sincpro/mobile/domain/entity";

class Visit extends Entity {
  place = "";
  customer_id = "";
  photo = "";
  isDone = false;
}
const visitsBoundedContext = new BoundedContext("visits");

class CommandEditVisit extends Command<Visit> {
  constructor(
    readonly uuid: string,
    readonly version: number,
    readonly values: Partial<Visit>,
  ) {
    super();
  }
}
class CommandCloseVisit extends Command<Visit> {
  constructor(
    readonly uuid: string,
    readonly version: number,
    readonly place: string,
  ) {
    super();
  }
}
class CommandAssignVisits extends Command<number> {
  constructor(
    readonly chosen: Selection<Visit>,
    readonly seller: string,
  ) {
    super();
  }
}
```

Lo que se agrega es quién responde por muchas y quién por una. Leer ya es un caso de uso de este paquete; escribir es el
del negocio.

```ts
import { defineCollection, defineRecord } from "@sincpro/client-framework/records";
import type { Criteria } from "@sincpro/criteria";
import { metaOf } from "@sincpro/mobile/domain/reads";
import {
  CommandGetEntity,
  CommandSearchEntities,
  commonBoundedContext,
} from "@sincpro/mobile/services";

const visits = defineCollection({
  meta: metaOf(Visit),
  name: "Visit",
  order: "place",
  search: (asked: Criteria<Visit>, call) =>
    commonBoundedContext.execute(new CommandSearchEntities(Visit, asked), call),
  commands: {
    assign: (chosen, { seller }: { seller: string }, call) =>
      visitsBoundedContext.execute(new CommandAssignVisits(chosen, seller), call),
  },
});

const visit = defineRecord({
  meta: metaOf(Visit),
  name: "Visit",
  get: (id, call) => commonBoundedContext.execute(new CommandGetEntity(Visit, id), call),
  save: ({ original, values }, call) =>
    visitsBoundedContext.execute(
      new CommandEditVisit(original.uuid!, original.version!, values),
      call,
    ),
  commands: {
    close: ({ uuid, version }: Visit, { place }: { place: string }, call) =>
      visitsBoundedContext.execute(new CommandCloseVisit(uuid, version, place), call),
  },
});
```

Las filas son las instancias de la entidad, con sus métodos. Con `changes: { model: "Visit" }` en el repositorio, lo que
guarda otra pantalla, un cron o la sincronización se vuelve a leer solo. Una pantalla de la web escribe lo mismo con las
operaciones de su servicio en lugar de estas funciones.

La pantalla abre esa colección y dice qué pide siempre, en qué orden y qué se ve de cada una. La búsqueda, la página
que sigue y el aviso cuando no hay señal ya están.

```tsx
/** Las que faltan cerrar de un cliente. Lo que la persona busque se suma a esto. */
export function PendingVisits({
  customer,
  onOpen,
}: {
  customer: string;
  onOpen: (visit: Visit) => void;
}) {
  const pending = useCollection(visits, {
    criteria: {
      all: [
        ["customer_id", "=", customer],
        ["isDone", "=", false],
      ],
    },
    order: "place",
    paging: "more",
  });
  return (
    <CollectionList collection={pending} onOpen={onOpen} title="Por cerrar">
      {({ place }) => <Display.ListItem title={place} />}
    </CollectionList>
  );
}
```

Con una sola condición se escribe sola, `criteria: ["isDone", "=", false]`, y un campo que la visita no tiene no compila.

### La ficha, sola o por partes

```tsx
import { useRecord } from "@sincpro/client-framework/react";
import { RecordForm } from "@sincpro/mobile/ui/records";
import { Actions } from "@sincpro/mobile-ui/Actions";

type Opened = {
  id: string;
  trail: readonly string[];
  onMove: (id: string) => void;
  onBack: () => void;
};

/** Cada campo por lo que su estructura dice. */
export function VisitForm({ id, onBack }: Opened) {
  return <RecordForm record={useRecord(visit, id)} onBack={onBack} />;
}

/** Por partes: unas por el nombre de sus campos, otra dibujada por la pantalla. */
export function VisitByParts({
  id,
  takePhoto,
  ...path
}: Opened & { takePhoto: () => Promise<string> }) {
  return (
    <RecordForm
      record={useRecord(visit, id)}
      title="Visita"
      {...path}
      sections={[
        { id: "data", title: "Datos", fields: ["place", "customer_id", "isDone"] },
        {
          id: "photo",
          title: "Foto",
          render: ({ record, change, disabled }) => (
            <Actions.Button
              disabled={disabled}
              onPress={async () => change({ photo: await takePhoto() })}
              title={record.photo ? "Tomar otra foto" : "Tomar la foto"}
            />
          ),
        },
      ]}
    />
  );
}
```

Lo que falta se dice antes de guardar. Un rechazo sale con las palabras del caso de uso. Si otro guardó antes, no se
sobrescribe nada. Volver, pasar a otro registro o recargar con algo escrito pregunta primero.

### Lo que se puede hacer con uno, y con los elegidos

Se escribe donde se define y queda en lo que está en pantalla. Nadie vuelve a decir cuál visita es, y olvidarse de lo
que pide no compila.

```tsx
import { useSelection } from "@sincpro/client-framework/react";

/** Cerrar la que está en pantalla. */
export function VisitToClose({ id, place }: { id: string; place: string }) {
  const record = useRecord(visit, id);
  const { close } = record.commands;
  return (
    <RecordForm
      record={record}
      actions={
        <Actions.Button
          disabled={close.busy}
          onPress={() => void close.run({ place })}
          title="Cerrar la visita"
        />
      }
    />
  );
}

/** Asignar las elegidas, todas juntas: un solo caso de uso. */
export function VisitsToAssign({ seller }: { seller: string }) {
  const list = useCollection(visits, { paging: "more" });
  const chosen = useSelection(list);
  const { assign } = list.commands;
  return (
    <CollectionList
      collection={list}
      selection={chosen}
      footer={
        <Actions.Button
          disabled={chosen.size === 0 || assign.busy}
          onPress={() => void assign.run(chosen.selection, { seller })}
          title={`Asignar ${chosen.size}`}
        />
      }
    >
      {({ place }, { toggle }) => <Display.ListItem onPress={toggle} title={place} />}
    </CollectionList>
  );
}
```

`run` ejecuta el caso de uso del teléfono con el registro como está al tocar el botón. Al terminar, el registro se vuelve
a leer una vez y lo que se estaba escribiendo sigue ahí. Si se negó, `close.error` dice por qué. `record.remove`,
`record.archive` y `record.restore` están cuando alguien los hace y mientras se pueden hacer.

### Contar, sumar y cruzar lo que hay en el teléfono

Quien define la colección dice también quién la agrupa. Es otro caso de uso de este paquete, y con eso la colección que
se ve en una lista se cruza en una tabla, sin señal:

```tsx
import { usePivot } from "@sincpro/client-framework/react";
import { calculated } from "@sincpro/client-framework/records";
import { measure } from "@sincpro/criteria";
import { CommandGroupEntities } from "@sincpro/mobile/services";

class Sale extends Entity {
  visit_id = "";
  product = "";
  amount = 0;
  units = 0;
  soldOn = new Date();
}
const sales = defineCollection<Sale>({
  meta: metaOf(Sale),
  name: "Sale",
  search: (asked, call) =>
    commonBoundedContext.execute(new CommandSearchEntities(Sale, asked), call),
  group: (asked, call) =>
    commonBoundedContext.execute(new CommandGroupEntities(Sale, asked), call),
});

/** Cada producto, lo que vendió en todos los meses y a qué precio; primero el que más vendió. */
export function SoldByProduct() {
  const products = usePivot(useCollection(sales, { paging: "more" }), {
    rows: "product",
    columns: [["soldOn", "month"]],
    measures: {
      Vendido: measure.sum("amount"),
      Unidades: measure.sum("units"),
      Precio: calculated(["Vendido", "Unidades"], (amount, units) => amount / units),
    },
    order: "-Vendido",
  });
  return products.rows.map((product) => (
    <Display.ListItem
      key={product.key}
      subtitle={products.columns
        .filter((month) => products.cellOf(product, month) !== undefined)
        .map((month) => month.names.join(" · "))
        .join(", ")}
      title={product.names.join(" · ")}
      value={String(product.total.measures?.Vendido)}
    />
  ));
}
```

- Las cifras son de **todas** las que coinciden con lo que la lista busca, no de las que están cargadas.
- Cada fila y cada columna dice cómo se llama (`names`): «Pagada» y no `paid`, «Enero de 2026» y no `2026-01`.
- Un campo que la estructura no tiene no compila.
- Al vender otra, la tabla se vuelve a contar sola.
- Sin `columns` es una tabla de cifras por producto. Para abrir cada grupo y ver los suyos está `useGroups`; para una sola
  cifra, `useCount`.
- Filas que la pantalla ya tiene se cuentan y se cruzan igual, sin definir nada: `useCollection(rows, { paging: "more" })`.

### Una lista o una ficha dentro de otra pantalla

`embedded` dice que la pieza es una parte de la pantalla donde se escribe: no trae barra, ni botón de volver, ni
búsqueda. Lo demás es igual, porque es la misma.

```tsx
/** La visita y lo que se vendió en ella, en una sola pantalla. */
export function VisitWithSales({ id, onBack, seeAll }: Opened & { seeAll: () => void }) {
  const sold = useCollection(sales, {
    criteria: ["visit_id", "=", id],
    paging: "more",
    pageSize: 5,
  });
  return (
    <RecordForm
      record={useRecord(visit, id)}
      onBack={onBack}
      sections={[
        { id: "data", title: "Datos", fields: ["place", "customer_id", "isDone"] },
        {
          id: "sales",
          title: "Ventas",
          render: () => (
            <CollectionList
              collection={sold}
              embedded
              emptyLabel="Sin ventas"
              onSeeAll={seeAll}
            >
              {({ product, amount }) => (
                <Display.ListItem title={product} value={String(amount)} />
              )}
            </CollectionList>
          ),
        },
      ]}
    />
  );
}
```

- **Una lista** muestra su primera página. Lo que sigue se trae con «Ver más», o se abre aparte con `onSeeAll`.
- **Una ficha** se guarda con su propio botón. La pantalla donde está pregunta también por ella antes de salir.
- **Una que no existe** no dibuja el formulario de una nueva: dibuja lo que diga `absent`, o nada.

### Varios registros en una pantalla, con un solo guardado

Cuál depende de cuál, en qué orden se guardan y qué quedó sin guardar lo resuelve `useAggregates`, el mismo de la web:
[su página](https://github.com/Sincpro-SRL/sincpro_client_framework/blob/main/docs/records/aggregates.md) tiene todo lo
que se le puede pedir. `AggregatesScreen` lo dibuja. Cada registro viene de donde esté: aquí la visita es de las tablas
del teléfono y el cliente, de un servicio.

```tsx
import { defineMeta, field } from "@sincpro/client-framework";
import { useAggregates } from "@sincpro/client-framework/react";
import { AggregatesScreen } from "@sincpro/mobile/ui/records";

type Customer = { id: string; name: string; phone: string };

/** El cliente, que tiene un servicio y no el teléfono. */
const customerOf = (service: {
  read: (id: string) => Promise<Customer>;
  save: (id: string, values: Partial<Customer>) => Promise<Customer>;
}) =>
  defineRecord<Customer>({
    meta: defineMeta({
      aggregate: "Customer",
      name: "Cliente",
      identity: "id",
      display: "name",
      fields: {
        id: field.text({ readonly: true }),
        name: field.text({ label: "Nombre", required: true }),
        phone: field.text({ label: "Teléfono" }),
      },
    }),
    name: "Customer",
    get: (id) => service.read(id),
    save: ({ id, values }) => service.save(id, values),
  });

/** La visita y su cliente. El cliente se lee cuando la visita dice cuál es. */
export function VisitAndCustomer({
  id,
  onBack,
  customer,
}: Opened & { customer: ReturnType<typeof customerOf> }) {
  const aggregates = useAggregates({
    visit: { record: visit, opened: id },
    customer: {
      record: customer,
      opened: ({ visit }) => visit.record?.customer_id,
    },
  });
  const { records } = aggregates;
  return (
    <AggregatesScreen
      aggregates={aggregates}
      title={records.visit.record?.place}
      onBack={onBack}
    >
      <RecordForm
        record={records.visit}
        embedded
        title="Visita"
        sections={[{ id: "data", title: "Datos", fields: ["place", "isDone"] }]}
      />
      <RecordForm record={records.customer} embedded title="Cliente" />
    </AggregatesScreen>
  );
}
```

- Hay un solo «Guardar». Guarda uno tras otro, en el orden en que se escribieron, y se detiene en el primero que se
  niega. Lo que ya se guardó, guardado queda.
- Dice de cuál es lo que falta y cuál se negó, con su motivo.
- Sin nada adentro, dibuja una ficha de cada uno.
- Un registro que una parte leyó por su cuenta, como cada una de varias entregas, entra en el mismo guardado mientras
  está en pantalla.
- **Cuando deben guardarse todos o ninguno** es un caso de uso sobre todos ellos. `useAggregates(…, { store })` lo llama
  desde el mismo botón.

## Preparar la aplicación

Las piezas del client leen su contexto. Va una vez, entre los `providers` del `AppShell`, con el idioma y lo que la
aplicación declara. Las palabras del client vienen en inglés hasta que se instalan otras.

```tsx
import { GlobalContext } from "@sincpro/client-framework/react";
import {
  defineEntity,
  installClientCopy,
  SPANISH_CLIENT_COPY_TU,
} from "@sincpro/client-framework/records";
import { defineAppShell, DomainModule } from "@sincpro/mobile";
import { sqliteDocuments } from "@sincpro/mobile/documents";
import type { ReactNode } from "react";

installClientCopy(SPANISH_CLIENT_COPY_TU);

/** Un nombre para los clientes: todo campo que apunta a «Customer» se elige de esta colección. */
const customerEntity = defineEntity({
  boundedContext: "sales",
  name: "Customer",
  collection: defineCollection({
    name: "Customer",
    rows: [{ id: "c-1", name: "Ferretería Sur" }],
  }),
});

const RecordsProvider = ({ children }: { children: ReactNode }) => (
  <GlobalContext currency="BOB" entities={[customerEntity]} language="es">
    {children}
  </GlobalContext>
);

class VisitsModule extends DomainModule {
  readonly key = "visits";
  readonly name = "Visitas";

  override repositories() {
    return {
      visits: sqliteDocuments(Visit, "visits", { changes: { model: "Visit" } }),
      sales: sqliteDocuments(Sale, "sales", { changes: { model: "Sale" } }),
    };
  }
  override boundedContexts() {
    return [visitsBoundedContext];
  }
}

export const shell = defineAppShell({
  domains: [new VisitsModule()],
  providers: [RecordsProvider],
});
```

## Ejemplo ejecutable

[`tests/ui/collection_and_record.test.ts`](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/tests/ui/collection_and_record.test.ts)
corre el mapeo de arriba sobre SQLite: la página que sigue, la búsqueda, la selección, el guardado, el conflicto y la
salida.
[`tests/ui/inside_a_screen.test.ts`](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/tests/ui/inside_a_screen.test.ts)
dibuja una lista y una ficha dentro de otra pantalla, y varios registros con un solo guardado. En el teléfono,
`make storybook` y **Framework / Muchos y uno**.

## Referencia

| Pieza                                | Qué hace                                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `CollectionList`                     | Dibuja una colección. `onOpen(row, trail)`, `selection`, `search={false}`, y la fila propia adentro   |
| `CollectionList embedded`            | La misma, dentro de otra pantalla. `onSeeAll`, `emptyLabel`                                           |
| `RecordForm`                         | Dibuja un registro. `sections`, `trail` y `onMove`, `onBack`, `onSaved`                               |
| `RecordForm embedded`                | El mismo, dentro de otra pantalla. `absent`                                                           |
| `AggregatesScreen`                   | Varios registros en una pantalla, con un solo guardado. `title`, `onBack`, `actions`                  |
| `RecordField`                        | Un campo por su estructura. `as` dibuja otro control; `from` dice de dónde se elige; `onOpen` lo abre |
| `ValueControl`                       | El control que pide un valor, para usarlo fuera de un registro                                        |
| `useCollectionListing`, `RecordList` | Lo mismo que `CollectionList`, para una lista propia. `RecordRows`, dentro de otra pantalla           |
| `useRecordForm`, `RecordView`        | Lo mismo que `RecordForm`, para una ficha propia o para interceptar el botón atrás del sistema        |
| `RecordPart`                         | Lo mismo que `RecordForm embedded`, con el dibujo de `useRecordForm`                                  |
| `useAggregatesForm`, `UnsavedSheet`  | Lo mismo que `AggregatesScreen`, para una pantalla propia, y la hoja que pregunta antes de salir      |

| Un campo es                         | En el teléfono                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Texto, texto largo, palabras        | Una caja de texto; las palabras, separadas por comas                                                                                                   |
| Número, importe                     | El teclado numérico. Un importe dice su moneda y no pierde sus decimales. «1.150» se lee uno con quince, y al salir del campo se ve lo que se entendió |
| Fecha, fecha y hora                 | El selector del sistema, en la zona horaria del negocio                                                                                                |
| Sí o no                             | Un interruptor                                                                                                                                         |
| Una opción, varias                  | Una hoja de opciones                                                                                                                                   |
| Otro registro                       | Una hoja que busca por nombre, si se sabe de dónde se elige                                                                                            |
| Un valor entero (una dirección)     | Sus campos, bajo su nombre                                                                                                                             |
| Líneas, archivos, texto con formato | Se leen. Para escribirlos, la pantalla dibuja el suyo (`as`)                                                                                           |

## Cuál usar: este registro o `RecordSession`

[`RecordSession`](records.md) edita un borrador con su propio tipo, distinto del registro, y se compone con otros en un
[espacio de trabajo](composition.md) con entregas pendientes. Este registro edita la estructura misma, con sus reglas, y
es el de la web. Los dos se dibujan con `RecordView`, así que se ven igual. Varios en una pantalla van con
`AggregatesScreen` si son de estos, y con `RecordScreen.Root` si son de los otros.

## Lo que no hace

No navega: dice qué se tocó y la aplicación abre. No decide permisos. No guarda borradores entre una apertura y otra,
salvo que quien define el registro diga quién los guarda (`drafts`). Y no cuenta el total en el encabezado de la lista:
muestra cuántos hay cargados.
