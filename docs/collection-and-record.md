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

### Filas que la pantalla ya tiene

Sin entidad, sin estructura y sin servidor. Salen en el orden en que se dieron.

```tsx
import { type Collection, useCollection } from "@sincpro/client-framework/react";
import { CollectionList } from "@sincpro/mobile/ui/records";

/** Una lista con nombre propio: recibe una colección, sea de quien sea, y solo dice cómo se ve. */
function MoveLinesList({ lines }: { lines: Collection<MoveLine> }) {
  return (
    <CollectionList collection={lines} title="Líneas del asiento">
      {(line) => <Display.ListItem title={line.account} value={String(line.amount)} />}
    </CollectionList>
  );
}

<MoveLinesList lines={useCollection(move.lines, { paging: "more" })} />;
```

La lista de un teléfono crece mientras se baja, así que su colección se abre con `paging: "more"`.

### Las tablas del teléfono, por sus casos de uso

Las lecturas genéricas ya son casos de uso de este paquete. La escritura es la del negocio.

```ts
import { defineCollection, defineRecord } from "@sincpro/client-framework/records";
import { metaOf } from "@sincpro/mobile/domain/reads";
import {
  CommandGetEntity,
  CommandSearchEntities,
  commonBoundedContext,
} from "@sincpro/mobile/services";

export const visits = defineCollection({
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

export const visit = defineRecord({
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

### La ficha, sola o por partes

```tsx
// Cada campo por lo que su estructura dice
<RecordForm record={useRecord(visit, id)} onBack={close} />

// Por partes: unas por el nombre de sus campos, otra dibujada por la pantalla
<RecordForm
  record={record}
  title="Visita"
  trail={trail}
  onMove={open}
  onBack={close}
  onSaved={(stored) => print(stored)}
  sections={[
    { id: "data", title: "Datos", fields: ["place", "customer_id", "isDone"] },
    {
      id: "photo",
      title: "Foto",
      render: ({ record, change, disabled }) => (
        <Camera disabled={disabled} photo={record.photo} onTaken={(photo) => change({ photo })} />
      ),
    },
  ]}
/>
```

Lo que falta se dice antes de guardar. Un rechazo sale con las palabras del caso de uso. Si otro guardó antes, no se
sobrescribe nada. Volver, pasar a otro registro o recargar con algo escrito pregunta primero.

### Lo que se puede hacer con uno, y con los elegidos

Se escribe donde se define y queda en lo que está en pantalla. Nadie vuelve a decir cuál visita es, y olvidarse de lo
que pide no compila.

```tsx
const record = useRecord(visit, id);
const { close } = record.commands;

<RecordForm
  record={record}
  actions={
    <Actions.Button
      disabled={close.busy}
      onPress={() => void close.run({ place })}
      title="Cerrar la visita"
    />
  }
/>;

const list = useCollection(visits, { paging: "more" });
const chosen = useSelection(list);
await list.commands.assign.run(chosen.selection, { seller: "ana" }); // todos juntos, un solo caso de uso
```

`run` ejecuta el caso de uso del teléfono con el registro como está al tocar el botón. Al terminar, el registro se vuelve
a leer una vez y lo que se estaba escribiendo sigue ahí. Si se negó, `close.error` dice por qué. `record.remove`,
`record.archive` y `record.restore` están cuando alguien los hace y mientras se pueden hacer.

## Preparar la aplicación

Las piezas del client leen su contexto. Va una vez, entre los `providers` del `AppShell`, con el idioma y lo que la
aplicación declara. Las palabras del client vienen en inglés hasta que se instalan otras.

```tsx
import { GlobalContext } from "@sincpro/client-framework/react";
import { installClientCopy, SPANISH_CLIENT_COPY_TU } from "@sincpro/client-framework/records";

installClientCopy(SPANISH_CLIENT_COPY_TU);

const RecordsProvider = ({ children }: { children: ReactNode }) => (
  <GlobalContext currency="BOB" entities={[customerEntity]} language="es">
    {children}
  </GlobalContext>
);

const shell = defineAppShell({ domains: [visitsModule], providers: [RecordsProvider] });
```

## Ejemplo ejecutable

[`tests/ui/collection_and_record.test.ts`](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/tests/ui/collection_and_record.test.ts)
corre el mapeo de arriba sobre SQLite: la página que sigue, la búsqueda, la selección, el guardado, el conflicto y la
salida. En el teléfono, `make storybook` y **Framework / Muchos y uno**.

## Referencia

| Pieza                                | Qué hace                                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `CollectionList`                     | Dibuja una colección. `onOpen(row, trail)`, `selection`, `search={false}`, y la fila propia adentro   |
| `RecordForm`                         | Dibuja un registro. `sections`, `trail` y `onMove`, `onBack`, `onSaved`                               |
| `RecordField`                        | Un campo por su estructura. `as` dibuja otro control; `from` dice de dónde se elige; `onOpen` lo abre |
| `ValueControl`                       | El control que pide un valor, para usarlo fuera de un registro                                        |
| `useCollectionListing`, `RecordList` | Lo mismo que `CollectionList`, para una lista propia                                                  |
| `useRecordForm`, `RecordView`        | Lo mismo que `RecordForm`, para una ficha propia o para interceptar el botón atrás del sistema        |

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
es el de la web. Los dos se dibujan con `RecordView`, así que se ven igual.

## Lo que no hace

No navega: dice qué se tocó y la aplicación abre. No decide permisos. No guarda borradores entre una apertura y otra,
salvo que quien define el registro diga quién los guarda (`drafts`). Y no cuenta el total en el encabezado de la lista:
muestra cuántos hay cargados.
