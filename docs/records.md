# Registros para una aplicación móvil

Cada proyecto declara el identificador, los Commands, la proyección editable y sus reglas. El framework coordina lecturas, cambios sin guardar, navegación y lotes. El host decide rutas y permisos. El diseño visual viene de `@sincpro/mobile-ui` 3.6.0.

El [ejemplo ejecutable](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/.rnstorybook/stories/Records.stories.tsx) incluye búsqueda, paginación, selección, dos secciones, validación entre secciones y un conflicto reproducible. En Storybook abre **Framework / Registros**. En **Edición**, desactiva un equipo y deja vacío el motivo. En **Conflicto**, edita el nombre de un equipo activo y guarda. La primera escritura simula otra versión. Comprueba que conservas lo escrito y que recargar pide confirmación.

Para empezar desde un módulo probado consulta [Clientes](../examples/customers/README.md). Si ya tienes una ficha, consulta [cómo extenderla](extensions.md) y [cómo probarla](testing.md).

## Contrato entre proyectos

| Necesidad                          | API móvil                                                         | Responsabilidad del proyecto                                        |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| Lista y ficha como en Web          | `defineRecords`, `RecordSession`, `useListing`                    | Identidad estable, filtros, orden y presentación                    |
| Lectura local de entidades         | `localRecords` en `@sincpro/mobile/ui/records`                    | Registrar el repositorio, esperar al bootstrap y definir el alcance |
| Ejecución como en Client           | `CommandBus.execute`, `failureOf`, `RecordBatch` sobre `runBatch` | Casos de uso, autorización, idempotencia y versión esperada         |
| Escenarios aislados como en Python | [Pruebas de módulos, cola y repositorios](testing.md)             | Reemplazar dependencias mutables por escenario                      |

## Qué conoce cada vista

La [misma lista y ficha de cuotas](../examples/collections/InstallmentScreens.tsx) se tipan con dos fuentes. El [ORM de Mobile](../examples/collections/installments.ts) devuelve una clase con métodos y una clave numérica. El [servicio de ejemplo](../examples/collections/service-installments.ts) devuelve un DTO plano identificado por texto. Cada fuente prepara sus filas y sus casos de uso. La pantalla recibe el contrato que consume.

- **Lista.** `Resource<Row>`, una función para obtener la clave y funciones para mostrar los datos. El host recibe `onOpen(key, trail)`. Una lista de consulta puede omitir edición y transporte.
- **Ficha.** `RecordSession` acepta `RecordEditor<Row, Key, Draft>`. Usa la lectura por clave, el borrador y la escritura del caso de uso, además de las reglas de validación opcionales. Una ficha abierta directamente puede prescindir de búsqueda y lista. Al guardar se conserva la versión original.
- **Identidad.** En `localRecords`, `records.meta.identity` identifica la instancia persistida y `records.meta.get_id` define cómo abrirla. `key(row)` debe devolver el campo de apertura con su tipo original. La clave numérica cero es válida. La colección conserva la instancia original y sus campos privados.
- **Filtros.** Criteria expresa el filtro, el orden y la página sobre los campos de cada fuente. Si una columna lógica se llama `name` en SQLite y `description` en el servicio, cada integración construye su consulta tipada. La vista no debe adivinar equivalencias de campos ni ocultar filtros descartados.

## Migración a Client 4

Las lecturas automáticas de `useServiceQuery` y los constructores `get` y `search` de `defineRecords` requieren `Query<R>` de `@sincpro/client-framework`. Es un subtipo de Command. Cambiar la base de los DTO de lectura propios y revisar que no provoquen escrituras. Las consultas genéricas del ORM ya cumplen el contrato. Mantener `Command` para guardar o cobrar por una acción explícita. En JavaScript, una escritura enviada como consulta se rechaza antes de llegar al bus.

## Lectura y escritura

Este adaptador alternativo usa las lecturas genéricas de SQLite y el Command de escritura del [ejemplo de clientes](../examples/customers/README.md). Guarda los fragmentos de esta guía junto a `module.ts`. La variante con `localRecords` es para el dispositivo y requiere que `createCustomersModule()` ya haya registrado el repositorio. El ejemplo usa [Commands propios](../examples/customers/records.ts) para poder ejecutar también sus lecturas en Node.

```ts
import { criteria } from "@sincpro/criteria";
import { localRecords } from "@sincpro/mobile/ui/records";
import { Customer, RenameCustomer } from "./domain/customer";
import type { CustomersModule } from "./module";

export function activeCustomers(module: CustomersModule) {
  return localRecords(Customer, {
    bus: module.bus,
    key: (row) => row.uuid,
    scope: criteria<Customer>().selection(["active", "=", true]),
    draft: (row) => ({ name: row.name ?? "" }),
    save: (row, draft) => new RenameCustomer(row.uuid, row.version, draft.name),
    validate: ({ name }) =>
      name.trim() ? [] : [{ id: "name", label: "Nombre", message: "Escribe un nombre." }],
  });
}
```

Crea `const customers = activeCustomers(module)` y `const source = customers.list()` una vez por instancia del módulo.

La clave debe coincidir con `DEFAULT_GET_ID()`. El mismo alcance se aplica a página, búsqueda literal con `customers.find(text)`, selector y lectura directa. `list(extra)` añade criterios solo a esa lista. Los filtros de presentación no sustituyen el control de acceso en el caso de uso. El Command de escritura devuelve la entidad confirmada con la misma clave. El repositorio comprueba la versión y comunica un conflicto si otra operación la cambió.

Para proyecciones o fuentes de otro tipo usa `defineRecords<T, K, Draft>` de `@sincpro/mobile/records`. Añade `get(key)` y `search(criteria)` que construyen Commands de `T` y `Page<T>`. Por defecto se ejecutan en `bus`. Puedes indicar otro `readBus`. El selector `records.lookup(text => criteria, row => ({ label: row.name }), 25)` devuelve una función asíncrona con opciones cuya propiedad `value` es la clave de la entidad.

## La misma entidad que en Web

Un registro puede estar en una tabla del teléfono, en un servicio o en la API de otra empresa, y la pantalla no lo sabe: recibe la entidad con sus registros, como en Web. `DocumentRecords` presenta un repositorio SQLite con la interfaz común de client-framework (`RecordRepository`).

```ts
import { entity, records } from "@sincpro/client-framework";
import { DocumentRecords, sqliteDocuments } from "@sincpro/mobile/documents";
import { metaOf } from "@sincpro/mobile/domain/reads";

// Dominio: qué es un ticket
export const ticketEntity = entity<Ticket>("support:ticket", {
  model: "Ticket",
  meta: metaOf(Ticket),
});

// Infraestructura: dónde están
const tickets = sqliteDocuments(Ticket, "tickets", { changes: { model: "Ticket" } });
export const supportTickets = records(ticketEntity, new DocumentRecords(tickets));
```

| Para dibujar con                        | Se usa                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Una pantalla propia, igual que en Web   | `useListing(supportTickets)` y `useRecord(supportTickets, id)` de `@sincpro/client-framework/react`            |
| `RecordList` y `RecordScreen` de Mobile | `editableRecords(supportTickets, { draft: ({ title }) => ({ title }) })`, y con eso `list()` y `RecordSession` |

`editableRecords` toma los registros de cualquier fuente. Si los contesta un servicio, lleva también sus `operations`.

- El registro es la entidad, con sus métodos. Guardar la lee de nuevo y cambia esa: la que está en pantalla no se toca, y si otra operación la guardó antes es un conflicto.
- Una clave que es un número se dice: `new DocumentRecords<Installment, number>(installments)`.
- Una regla va en un caso de uso sobre la operación (`AnsweredByRepository`), no en el repositorio.
- Con `changes`, lo que guarda un cron o una sincronización también llega a la pantalla.
- Una fuente propia se comprueba con las mismas pruebas que esta: `repositoryChecks` de `@sincpro/client-framework/testing`.

La interfaz y cómo escribir otra fuente están en [la guía de client-framework](https://github.com/Sincpro-SRL/sincpro_client_framework/blob/main/docs/records/repositories.md).

## Del listado al editor

- Mantén una instancia estable de `source` por alcance. `useListing(source, customers.key, asked)` conserva la paginación mientras los criterios son equivalentes. `RecordList` entrega la instancia original y las acciones `open` y `toggle` al render de cada fila. `selected` contiene solo las claves cargadas.
- En `onOpen(key, trail)` crea `new RecordSession(customers, trail, onLeave)`, guarda la sesión y llama a `session.open(key)`. El recorrido conserva el orden de las páginas cargadas al entrar. Para una apertura directa usa `[key]`. La posición inicial del paginador es 1. Los identificadores pueden ser 0.
- Pasa la sesión a `RecordScreen` o compón una presentación con `useRecord(session)`. Cada sección tiene un `id` único, `title`, `render` y opcionalmente `fields`. El tipo de las rutas se infiere del borrador. En secciones extraídas usa `satisfies RecordScreenProps<Customer, string, CustomerDraft>["sections"]`. El editor entrega `record`, `draft`, `change`, `disabled` y `error(field)`. Proyecta valores independientes e inmutables. Reemplaza listas y objetos al cambiar. Para igualdad profunda declara `equal`.
- Los errores de `ChecksFailed` conservan la ruta de campo. Para otros errores usa `issuesOf`. Una incidencia puede indicar `section`. Sin un destino explícito válido se elige la coincidencia más específica de `fields` y luego la primera sección como respaldo. El host puede enfocar el campo con `onFocusError`.
- Si un permiso puede retirar la pantalla durante el guardado, usa [recuperación por sesión](composer.md#revocación-con-un-editor-abierto). `session.captureDraft` permite esperar ese intento antes de reabrir el registro.
- Pide salir con `session.leave()`, también al interceptar el gesto o botón atrás del host. El callback de salida se ejecuta al confirmar. Un editor propio usa `pending`, `cancel()` y `resolve("save" | "discard")`. Un guardado rechazado conserva el borrador. Una recarga fallida tras elegir descartar conserva el trabajo hasta disponer de la nueva versión. `onSaved` recibe la respuesta confirmada antes de continuar.
- La sesión vive en memoria. El proyecto conserva los borradores que deban sobrevivir a un reinicio. La sesión tampoco ejecuta sincronización remota automática. Los cambios locales se guardan mediante el caso de uso y la política de entrega del módulo.

## Operaciones sobre una selección

Para actualizar los detalles de varias filas antes de exportarlas, lee cada cliente por su clave. La misma función sirve para reintentar únicamente las lecturas que no terminaron.

```ts
import { RecordBatch } from "@sincpro/mobile/records";
import { type Customer, GetCustomer } from "./domain/customer";
import type { CustomersModule } from "./module";

export function customerDetails(module: CustomersModule) {
  const batch = new RecordBatch<string, Customer>();
  const read = (key: string, { signal }: { signal?: AbortSignal }) =>
    module.bus.execute(new GetCustomer(key), { signal });
  return {
    batch,
    load: (selected: ReadonlySet<string>) =>
      batch.run([...selected], read, { concurrency: 2 }),
    retry: () => batch.retry(read, { concurrency: 2 }),
  };
}
```

Conserva `const details = customerDetails(module)` entre renders, llama a `details.load(listing.selected)` y lee el progreso con `useRecordBatch(details.batch)`. `details.batch.cancel()` propaga la señal y frena los siguientes trabajos. `details.retry()` toma solo los fallidos y omitidos. Para escrituras comprueba el resultado por elemento antes de reintentar un fallo de negocio. Una operación ya confirmada sigue vigente. La cola durable del módulo cubre trabajos que deben continuar tras cerrar la aplicación.

## Evidencia en Android

Capturas de la historia Edición con datos de ejemplo en Expo Go 58, emulador Android API 36. La selección se comprobó dentro de Storybook. Para probar la edición se montó la misma historia directamente con el tema de Storybook. El equipo 2 pasó de activo a inactivo tras escribir el motivo y elegir Guardar y continuar.

[1. Selección](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/records/mobile-selection.png) · [2. Validación entre secciones](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/records/mobile-validation.png) · [3. Teclado y guardado](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/records/mobile-pending.png) · [4. Confirmación](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/records/mobile-confirm.png) · [5. Ficha siguiente](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/records/mobile-next.png) · [6. Lista actualizada](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/records/mobile-result.png)

## Ejecutar la capa de aplicación desde una pantalla

Importá `useServiceQuery`, `useServiceCommand`, `ServiceQueryStatus`, `useRunning` y `ServiceButton` desde `@sincpro/mobile/ui/services`. La pantalla usa el mismo bounded context que un cron. El Feature o ApplicationService recibe el repositorio local o el cliente generado mediante sus dependencias.

```tsx
// Infraestructura del módulo
const model = Ticket.name;
const tickets = sqliteDocuments(Ticket, "tickets", { changes: { model } });

// Pantalla del host
function TicketScreen({ id, onDone, onError }: Props) {
  const ticket = useServiceQuery(ticketBoundedContext, new ReadTicket(id), {
    follows: [{ model, key: id }],
  });
  return (
    <ServiceButton
      title="Cobrar"
      disabled={ticket.status !== ServiceQueryStatus.READY}
      run={() => ticketBoundedContext.execute(new PayTicket(id))}
      onDone={onDone}
      onError={onError}
    />
  );
}
```

Usá Commands de lectura con campos serializables. La consulta identifica la lectura por el bus, la clase y los valores del DTO. Al cambiar de lectura o desmontar la pantalla cancela la anterior. Con `enabled: false` espera al bootstrap. Para una lista omití `key`. Para reintentar llamá a `ticket.refetch()` y para mostrar una falla consultá `ticket.error`.

Los repositorios con `changes` anuncian los UUID confirmados en `processChanges`. Para aislar una sesión pasá el mismo `changeFeed()` en `changes: { model, feed }` del repositorio y en `changes: feed` de la consulta. Dentro de `sqliteUnitOfWork` usá `unit.repository(Ticket)`. La unidad agrupa los cambios al confirmar y los descarta al revertir. El SQL manual queda fuera de estos avisos. Si la vista de registros ya recibe estos avisos configurá `announcesWrites: true`.

Para controles propios usá `const pay = useServiceCommand(ticketBoundedContext, PayTicket)` y `await pay.execute(new PayTicket(id))`. El hook expone `busy`, `response`, `error` y `reset()`. Para una función asíncrona existente, `useRunning(fn)` ofrece el mismo estado con `run`. Ambos guardan la falla en `error` y rechazan la promesa. Capturá el rechazo en el controlador del gesto. Un segundo envío mientras el primero sigue activo se rechaza sin llamar al bus. En `ServiceButton` pasá directamente la promesa del bus que rechaza ante una falla, así solo llama a `onDone` si tuvo éxito. El bloqueo de doble toque es por control y el caso de uso sigue siendo responsable de la idempotencia.

### Cambio de operador

Para una sesión offline pasá `{ session }` a `useServiceCommand`, `useServiceQuery` y `useRunning`, y la misma prop a `ServiceButton`. El bloqueo oculta las respuestas anteriores. Un nuevo ingreso vuelve a consultar incluso si la clase, los campos del DTO y el bus siguen iguales. Las pantallas con sesión de aplicación usan por defecto los cambios del orquestador. Con una identidad externa, pasá también una clave `scope` estable que cambie al cambiar de cuenta o empresa.

Si una escritura termina después de cambiar de sesión, consultá el estado del recibo original antes de reenviar. El cambio de sesión invalida la respuesta para esa pantalla y la escritura puede haber llegado a destino.
