# Varias entidades en una pantalla móvil

Una ficha puede tener un pago, un socio, una cuenta opcional y una lista de cuotas. Cada agregado conserva su versión y su borrador. El host decide por dónde se entra, qué puede ver el usuario y adónde se navega. El [ejemplo ejecutable de cobranza](../examples/collections/README.md) incluye la pantalla, el modelo local, el cambio de transporte y las pruebas sobre SQLite.

## Elegir el punto de entrada

| Necesidad                                                              | Empezar con                                                                                 |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| CRUD de un agregado con secciones, errores y siguiente/anterior        | [RecordScreen y RecordSession](records.md)                                                  |
| Servicios existentes con Commands                                      | `defineRecords` o `localRecords` para lecturas del contexto común                           |
| Un cliente generado, SQLite con servicios propios u otra API asíncrona | `recordsFromService` con `read`, `search`, `write`, `key` y `draft`                         |
| Varias entidades o una pantalla propia                                 | `recordView`, `RecordWorkspace` y los hooks de `@sincpro/mobile/ui/records`                 |
| La misma operación hoy en el teléfono y después en un servidor         | `localOperation`, `localOperations` y `routeOperations` junto a `apiOf` de Client Framework |

Mantener la definición de datos estable por sesión. Cada `recordView` nombra una entidad con contexto, por ejemplo `people.Member`. Una clave identifica una instancia dentro de esa vista. No mezclar claves numéricas y textuales en un mismo contrato. Se distinguen en el editor, pero Client serializa las claves del canal de cambios como texto. Varias vistas de la misma instancia comparten la lectura y deben compartir el mismo objeto `records`.

## Backend local y cambio por operación

Usar los descriptores publicados por el cliente generado cuando existan. Este ejemplo mínimo define uno para un proyecto que recién empieza. Se conserva la firma del cliente y la opción de inyectar cualquier `OperationTransport`.

```ts
import {
  apiOf,
  changeFeed,
  operation,
  type OperationTransport,
} from "@sincpro/client-framework";
import { localOperation, localOperations, routeOperations } from "@sincpro/mobile/operations";

const approve = operation<{ id: string; version: number }, void>({
  identity: "billing.Approve",
  query: false,
  role: "command",
  entities: ["billing.Payment"],
  targets: { "billing.Payment": "id" },
  rest: { method: "POST", path: "/payments/{id}/approve" },
});

export function billing(
  save: (id: string, version: number) => Promise<void>,
  server?: OperationTransport,
) {
  const changes = changeFeed();
  const local = localOperations(
    [localOperation(approve, ({ id, version }) => save(id, version))],
    changes,
  );
  const transport = server ? routeOperations(local, server, [approve]) : local;
  return { changes, api: apiOf({ approve }, transport) };
}
```

- El binding llama a un servicio, un `boundedContext.execute` o un repositorio local. Valida datos, permisos y versión en el caso de uso. El transporte no genera tablas ni transforma DTOs en entidades. Si el backend devuelve JSON, decodificarlo al entrar al servicio. El ejemplo usa `obj` para sus documentos sencillos.
- El mapa se construye por `identity`. Las identidades han de ser únicas y coincidir en entrada y salida. Los descriptores locales controlan las invalidaciones. Las lecturas aceptan `signal`. La cancelación en curso depende del adaptador. El transporte no revierte una escritura ya confirmada.
- Para migrar, inyectar un transporte REST o JSON-RPC configurado por el host y elegir qué operaciones publica. Un error remoto llega al llamador. Reintentar una escritura ambigua exige una clave idempotente que también respete el servicio. Si la lectura sigue en SQLite, aplicar la respuesta en la proyección local antes de anunciar, o enrutar también las lecturas. Cambiar de transporte por sí solo no sincroniza réplicas.
- Inyectar el mismo `changeFeed()` en los transportes y workspaces de una cuenta. Si escribe el transporte, usar `announcesWrites: true` en `recordView`. Si escribe la sesión directamente, la vista anuncia por defecto. Las acciones con `command` anuncian su destino por defecto si la vista no lo hace. En una acción con `run` declarar `affects` cuando el servicio no anuncie. Evitar anuncios duplicados. Una lista escucha por entidad porque un cambio puede alterar la pertenencia al filtro.

## Operaciones independientes de la pantalla

El punto de entrada `@sincpro/mobile/operations` funciona sin React, Expo, SQLite ni el compositor. El host crea un proveedor por origen y comparte un canal de cambios por cuenta. El dominio expresa qué necesita. El adaptador traduce los nombres, formatos y errores del servicio. Las rutas HTTP, credenciales y decisiones de sincronización se quedan en el host o en su paquete de integración.

| Necesidad                                   | Qué implementar                                                                                                                                                               |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aplicación offline sin servidor             | Vincular cada operación con `localOperation` y ejecutar el caso de uso local. El repositorio confirma la transacción.                                                         |
| Aplicación con una API o SDK propios        | En fichas, implementar `RecordService`. En operaciones, inyectar un `OperationTransport` y validar la respuesta del proveedor cuando difiera del contrato.                    |
| Backend Python Sincpro                      | Exportar `sincpro.client-contract/1`, generar el cliente con `sincpro-client generate` e importar sus `operations` y `clientOf`. La generación ocurre fuera del bundle móvil. |
| Lecturas locales y algunos comandos remotos | Usar `routeOperations` para mover operaciones de a una. Con varios proveedores y una lista cerrada, usar `composeOperations`.                                                 |
| Impresora, escáner o SDK de un ERP          | Definir un puerto de dominio e inyectar el adaptador en el bounded context. Si solo la app lo necesita, mantenerlo en su módulo.                                              |

### Un flujo con varios proveedores

El siguiente ejemplo declara operaciones para una app que empezó sin backend. Con un cliente generado, usar las referencias publicadas y reemplazar `apiOf(descripcion, transporte)` por `clientOf(transporte)`. El identificador de una operación usa el nombre del bounded context de Python. El método JSON-RPC puede usar otro nombre.

```ts
import {
  apiOf,
  type ChangeFeed,
  jsonRpcOperations,
  operation,
} from "@sincpro/client-framework";
import {
  composeOperations,
  type OperationProvider,
  emptyCommandResponse,
  localOperation,
  localOperations,
  withResponseDecoder,
} from "@sincpro/mobile/operations";

type Shipment = { id: string; version: number };
const shipment = operation<{ id: string }, Shipment>({
  identity: "shipping.QueryGetShipment",
  role: "get",
  query: true,
  entities: ["Shipment"],
  targets: {},
});
const confirm = operation<{ shipment_id: string; version: number }, null>({
  identity: "shipping.CommandConfirmShipment",
  role: "command",
  query: false,
  entities: ["Shipment"],
  targets: { Shipment: "shipment_id" },
  rpc: { method: "shipping.confirm_shipment" },
});

export function shipping(
  changes: ChangeFeed,
  read: (id: string, signal?: AbortSignal) => Promise<Shipment>,
  confirmation: OperationProvider,
) {
  const local = localOperations(
    [localOperation(shipment, ({ id }, { signal }) => read(id, signal))],
    changes,
  );
  const transport = composeOperations(
    [{ operations: [shipment], transport: local }, confirmation],
    [shipment, confirm],
  );
  return apiOf({ shipment, confirm }, transport);
}

export function offline(
  changes: ChangeFeed,
  save: (id: string, version: number) => Promise<void>,
) {
  const transport = localOperations(
    [
      localOperation(confirm, async ({ shipment_id, version }) => {
        await save(shipment_id, version);
        return null;
      }),
    ],
    changes,
  );
  return { operations: [confirm], transport };
}

export function server(changes: ChangeFeed, endpoint: string) {
  return {
    operations: [withResponseDecoder(confirm, emptyCommandResponse)],
    transport: jsonRpcOperations({ endpoint, changes }),
  };
}
```

- Elegir el proveedor al componer el flujo. Evitar cambiar el destino al perder conectividad durante una escritura. Un error no dispara un segundo intento en SQLite. Para lecturas locales tras una confirmación remota, actualizar la proyección antes del aviso o mover también la lectura al servidor.
- El segundo argumento de `composeOperations` declara el contrato completo del módulo. Si falta una operación, sobra una o cambia su efecto, la composición falla antes de la primera llamada. Una lista vacía exige cero operaciones. Si se omite el contrato, la validación de cobertura se hace al llamar. La lista describe las rutas publicadas, sin comprobar la disponibilidad de red ni la aceptación de un cobro.
- El transporte publicado decide el método y la ruta. Dos proveedores con la misma identidad se rechazan al componer. Una operación desconocida en `composeOperations` produce `OperationNotPublished`. En `routeOperations` lo que queda fuera de la lista sigue en el proveedor local.
- El cliente infiere entrada y salida por operación. Al despachar se validan rol, lectura o escritura, entidades, campos destino, claves múltiples, generación de id y streaming. Estos metadatos no validan el contenido de un JSON. Para datos externos, usar un decodificador síncrono que reciba `unknown` y devuelva el tipo generado o lance un error.
- `emptyCommandResponse` acepta `null` y el objeto vacío que devuelve JSON-RPC de Python para un Command sin respuesta. Aplicarlo solo al contrato que declara `null`. Si el decodificador falla después de una escritura, `failureOf` informa `unknown_outcome`. La cola móvil aparta el mensaje completo con motivo `INVALID_OPERATION_RESPONSE`, incluso si admite reintentos. El comprobante muestra `unknown`. El reintento genérico queda bloqueado. El caso de uso del proyecto decide cómo verificar el resultado. Otras pérdidas de respuesta siguen la política de Client Framework. Para ellas, el caso de uso debe consultar el estado antes de repetir o usar un servidor que garantice idempotencia.
- Al inyectar el transporte o el cliente como dependencia de un Feature, Client Framework propaga contexto, traza y señal por ejecución. Una lectura que termina tras la cancelación descarta la respuesta. La cancelación no revierte una escritura confirmada. Un aviso del transporte remoto pide releer y puede llegar después de un rechazo. Para saber si se entregó una operación, consultar su estado durable.

Para instrumentar llamadas directas de una pantalla con `screensOperations`, envolver una sola vez el transporte compuesto con proveedores sin instrumentar. La composición conserva la marca de instrumentación cuando todas las rutas ya están instrumentadas y ninguna agrega un decodificador. Si hay decodificadores, la traza exterior incluye la validación. Combinar una traza exterior y proveedores ya instrumentados puede generar trazas anidadas.

### Recuperar una escritura sin duplicarla

Para una respuesta ilegible tras una escritura, el proveedor puede haber aplicado el cambio. El mensaje conserva su identificador y sus fallos en SQLite. Tanto la pantalla de eventos como la de fallidos indican **Por verificar**. El proyecto puede usar `requiresReconciliation(record.failures)` de `@sincpro/mobile/domain/events` en sus propias pantallas.

1. Consultar al proveedor por el identificador estable de la operación. Conservar evidencia del resultado por cuenta antes de limpiar el historial o de que venza su retención.
2. Si el proveedor confirma el efecto, actualizar la vista local. Si la respuesta sigue siendo incierta, mantener el caso abierto.
3. Si se confirma que el efecto no ocurrió, el caso de uso puede volver a pedirlo con la clave de idempotencia original. El framework no deduce el estado del proveedor ni implementa la reconciliación de negocio.

`CommandRetryEvents` recibe las filas revisadas. SQLite compara el momento del fallo, los intentos y los errores antes de devolverlas a pendientes. Una selección obsoleta o una respuesta que requiere verificación no cuentan como reintentos. La variante de bajo nivel `eventStore.retry(ids)` actúa sobre el fallo actual y también bloquea estos resultados inciertos. Para pantallas usar el Command con las filas. `CommandResendEvent` aplica la misma protección a los fallidos, omite pendientes y solo crea una copia de un mensaje entregado.

**Antes de volver a una versión anterior**, revisar los mensajes apartados con motivo `INVALID_OPERATION_RESPONSE`. Las versiones previas pueden mostrarlos como rechazados y permitir su reenvío manual. Conservar su estado y reconciliarlos antes de habilitar acciones de recuperación en esa versión.

Storybook → Framework → Actividad → Verificar entrega en Android. [Resultado por verificar](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/operations/verify.png) y [fallo con reintento](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/images/operations/retry.png).

La prueba de paquete regenera un cliente desde el contrato de envíos exportado por Python. Verifica tipos, ejecución local, JSON-RPC en memoria y las claves de los cambios. Para regenerar también el contrato y ejecutar el gateway Python en proceso, usar `make test-python-contract PYTHON=/ruta/al/entorno/bin/python` desde el repositorio del framework móvil con `sincpro-framework` instalado en ese entorno. La suite normal usa el contrato guardado y funciona sin Python.

## Componer la pantalla

Ver [Collections.tsx](../examples/collections/Collections.tsx). Las piezas se pueden usar gradualmente.

1. Crear un `useRecordWorkspace(feed)` por pantalla. El host llama a `setOnline` al cambiar la conectividad, a `refresh` al retomar foco y reemplaza el scope al cambiar de usuario o empresa. Desmontar también las rutas de la sesión anterior. En uso sin React cerrar con `dispose()`. El workspace de una pantalla no controla las demás.
2. Llamar a `useRecordBlock(workspace, view, id)` por agregado. Una clave ausente no consulta. Para N filas usar componentes hijos o `Related`, sin llamar hooks dentro de bucles. `RecordScreen.Aggregate` muestra la carga, el reintento y las acciones de borrador. El render recibe la entidad original, `draft`, `change`, `error` y `disabled`. Mantener las líneas propiedad del agregado dentro de su borrador o de su caso de uso.
3. Pasar a `RecordScreen.Root` el `entry` y las `actions` combinadas de `block.offers(...)`. La acción principal da prioridad al registro de entrada. Para operaciones de negocio usar `command` y, si corresponde a otro contexto, pasar su `bus`. Reservar `run` para interacciones de la vista o adaptadores propios. Conservar la instancia de `recordAction` entre renders mientras haya una confirmación abierta. Si cambian la acción, la entidad o las condiciones, se cancela esa confirmación. Usar `primary` para la más frecuente y `danger` o `confirm` para pedir confirmación. `when` controla visibilidad, `blocked` comunica el motivo, `requiresNetwork` protege también la ejecución. El bloqueo de doble toque es por destino. Una acción sobre una cuota propiedad del pago se vincula al pago. Para una cuota independiente se vincula a la cuota. En listas sin editor, `RecordScreen.Actions` observa las ofertas mientras están visibles. Una notificación coincidente invalida la fila original y su confirmación hasta recibir otra instancia de la lectura. En una UI propia, llamar a `const release = workspace.watchOffers(offers)` al presentar la lista, confirmar antes de `workspace.run` y llamar a `release()` al reemplazar o retirar las ofertas. Al volver a presentar la misma oferta, el workspace comprueba si hubo cambios en ese registro, en toda su entidad o un `refresh()` mientras estuvo oculta. Presentar otra acción sobre el mismo registro no reactiva la que se retiró. Un registro con `version` numérica debe usar versiones crecientes. Tras guardar, el workspace rechaza copias con una versión inferior o ausente. Para datos sin versión, volver a consultar antes de ofrecer acciones sobre filas que el workspace nunca vio. Verificar siempre la versión y permisos al ejecutar el caso de uso.
4. El pie muestra cambios mientras hay borradores. Con `footer` el host puede darle prioridad a una selección antes de las acciones de negocio. `RecordScreen.Actions` también sirve dentro de una fila. Una pantalla sin raíz puede usar los hooks y `actionMenu` y presentar su propia confirmación. Nunca montar dos hojas para la misma decisión. Si fallan varias acciones, el pie identifica el registro y la acción de cada aviso, uno a la vez. En una UI propia, `useWorkspaceState(workspace).problems` expone los avisos en orden de llegada y `problem` el primero. Usar `workspace.clearProblem(aviso)` para cerrar solo el aviso mostrado. Reutilizar la instancia de `recordAction` al reintentar. Dos menús pueden compartir un id de texto y tener acciones independientes. Reintentar la misma acción sobre el mismo destino actualiza su aviso si falla o lo retira si tiene éxito. La historia **Framework / Cobranza / Errores** muestra el conflicto del pago 43 y el aviso del pago 44 al cerrar el anterior.
5. Atrás, gesto, siguiente y enlace pasan por `workspace.request(() => navegar())` desde el host. El botón `onBack` de Root ya lo hace. Enlazar el guard a la salida nativa del host y evitar volver a interceptar la navegación autorizada. El callback se ejecuta una vez tras resolver cada borrador. `cancel` conserva los cambios. `resolve("save")` y `resolve("discard")` avisan por cada editor. Un fallo deja el borrador en pantalla. Cada guardado confirmado es independiente. Para todo o nada usar un caso de uso transaccional.
6. `RecordScreen.Disclosure` monta el contenido al abrirlo. Poner el hook dentro del hijo. Al plegar se liberan lectores limpios y se retienen los borradores. Al guardar o descartar el último cambio se libera el editor plegado para que la lista pueda operar sobre su propia instancia. Si el guardado falla, el borrador sigue disponible. Para consultar un editor sin tomar posesión usar `reading(view, key)`. Si la transición vuelve a llamar a `open(view, key)` sobre un editor plegado, conserva la sesión para uso sin React. `Related` muestra una muestra de un `Resource` estable, por ejemplo `records.list(scope)`. `onSeeAll` recibe ese mismo origen acotado. El host mantiene el cursor, la posición y la selección de la lista al abrir otra ruta. Para listas grandes usar `RecordList` y paginación, sin cargar todo el catálogo.
7. Para aportes de otros dominios, el dueño exporta un `recordPoint<T>` estable. El host reúne los valores con `collect`. `before` y `after` ordenan por id, las referencias a módulos ausentes son opcionales. Duplicados y ciclos son errores de configuración. `RecordScreen.Added` aísla fallos de render por aporte y expone `onError`. Los errores asíncronos se gestionan en el servicio o bloque.
8. Para selección masiva combinar `chosen`, `allMatching` y `toggled` de Client con `selectionKeys`. Proporcionar `source` ya acotado, `identity`, `key`, `limit` y opcionalmente `signal`. Las claves explícitas se toman directamente. La consulta filtrada rechaza filtros descartados, duplicados, cursores repetidos o excesos. Usar `RecordBatch` por entidad con cancelación y reintento parcial. Para cientos de miles de filas enviar el criterio a una operación específica del backend.

## Offline, entrega y recuperación

| Modelo                          | Qué puede mostrar la pantalla                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| SQLite como única autoridad     | Guardado en este dispositivo al confirmar el repositorio. Puede funcionar sin servidor.                                                  |
| Copia de respaldo del archivo   | Último respaldo según el servicio de backup del host. Una copia no confirma operaciones individuales ni resuelve ediciones concurrentes. |
| SQLite y entrega de eventos     | Guardado local, pendiente, entregado, rechazado o conflicto, según el mensaje durable.                                                   |
| Operación exclusivamente remota | Requiere conexión y confirmación del servicio.                                                                                           |

Para entrega durable usar `StoreMode.RELAY` y registrar el evento de dominio en la entidad. Conservar el id que devuelve `record` en el documento guardado en la misma transacción. El handler recibe `this.execution.causationId` y lo propaga como clave idempotente. Un handler que confirma antes de recibir respuesta del servidor solo prueba entrega al handler. El receptor define el alcance de la confirmación. Evitar dos colas para el mismo efecto.

Después del bootstrap crear un `storedRecordDelivery(Event.eventName)` estable por consumidor desde `@sincpro/mobile/ui/records`. `useRecordDelivery(delivery, messageId)` consulta SQLite y escucha ese id. Sin id devuelve `local`. Tras purga o error devuelve `unknown`, nunca éxito implícito. Usar `delivery.refresh()` al retomar el foco. Otra persistencia puede implementar `DeliverySource`. Los conflictos requieren revisar y recargar el dato o resolverlo en el dominio. Una señal en memoria puede perderse con el proceso. Los borradores sin guardar viven solo en la pantalla.

Si solo hace falta respaldo, el host contrata un almacenamiento, define snapshots coherentes, cifrado, retención y restauración por cuenta. Esta biblioteca no envía bases de datos ni presupone un proveedor. Para habilitar operación entre varios dispositivos se necesita una política adicional de identidad, versiones, conflictos y reconciliación.

## Antes de integrar

Probar éxito, rechazo y cancelación por operación. Probar cierre y reapertura de la vista, cambio de cuenta, trabajo sin red, versión concurrente y reintento tras pérdida de respuesta. Compilar contra el paquete publicado. Ver [pruebas](testing.md) y [guía para agentes](agents.md).
