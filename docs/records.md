# Registros para una aplicación móvil

Cada proyecto declara el identificador, los Commands, la proyección editable y sus reglas. El framework coordina lecturas, cambios sin guardar, navegación y lotes. El host decide rutas y permisos. El diseño visual viene de `@sincpro/mobile-ui` 3.6.0.

El [ejemplo ejecutable](../.rnstorybook/stories/Records.stories.tsx) incluye búsqueda, paginación, selección, dos secciones, validación entre secciones y un conflicto reproducible. En Storybook abre **Framework / Registros**. En **Edición**, desactiva un equipo y deja vacío el motivo. En **Conflicto**, edita el nombre de un equipo activo y guarda. La primera escritura simula otra versión. Comprueba que conservas lo escrito y que recargar pide confirmación.

## Contrato entre proyectos

| Necesidad                          | API móvil                                                         | Responsabilidad del proyecto                                        |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| Lista y ficha como en Web          | `defineRecords`, `RecordSession`, `useListing`                    | Identidad estable, filtros, orden y presentación                    |
| Lectura local de entidades         | `localRecords` en `@sincpro/mobile/ui/records`                    | Registrar el repositorio, esperar al bootstrap y definir el alcance |
| Ejecución como en Client           | `CommandBus.execute`, `failureOf`, `RecordBatch` sobre `runBatch` | Casos de uso, autorización, idempotencia y versión esperada         |
| Escenarios aislados como en Python | [Pruebas de módulos, cola y repositorios](testing.md)             | Reemplazar dependencias mutables por escenario                      |

## Lectura y escritura

Con un repositorio de documentos registrado, la configuración de una ficha existente se reduce a sus diferencias de dominio. Aquí `Customer`, `RenameCustomer` y el bounded context pertenecen al proyecto.

```ts
import { criteria } from "@sincpro/criteria";
import { localRecords } from "@sincpro/mobile/ui/records";

const customers = localRecords(Customer, {
  bus: customersBoundedContext,
  key: (row) => row.uuid,
  scope: criteria<Customer>().selection(["active", "=", true]),
  draft: (row) => ({ name: row.name ?? "" }),
  save: (row, draft) => new RenameCustomer(row.uuid, row.version, draft.name.trim()),
  validate: ({ name }) =>
    name.trim() ? [] : [{ id: "name", label: "Nombre", message: "Escribe un nombre." }],
});
const source = customers.list();
```

La clave debe coincidir con `DEFAULT_GET_ID()`. El mismo alcance se aplica a página, búsqueda literal con `customers.find(text)`, selector y lectura directa. `list(extra)` añade criterios solo a esa lista. Los filtros de presentación no sustituyen el control de acceso en el caso de uso. El Command de escritura devuelve la entidad confirmada con la misma clave. El repositorio comprueba la versión y comunica un conflicto si otra operación la cambió.

Para proyecciones o fuentes de otro tipo usa `defineRecords<T, K, Draft>` de `@sincpro/mobile/records`. Añade `get(key)` y `search(criteria)` que construyen Commands de `T` y `Page<T>`. Por defecto se ejecutan en `bus`. Puedes indicar otro `readBus`. El selector `records.lookup(text => criteria, row => ({ label: row.name }), 25)` devuelve una función asíncrona con opciones cuya propiedad `value` es la clave de la entidad.

## Del listado al editor

- Mantén una instancia estable de `source` por alcance. `useListing(source, customers.key, asked)` conserva la paginación mientras los criterios son equivalentes. `RecordList` entrega la instancia original y las acciones `open` y `toggle` al render de cada fila. `selected` contiene solo las claves cargadas.
- En `onOpen(key, trail)` crea `new RecordSession(customers, trail, onLeave)`, guarda la sesión y llama a `session.open(key)`. El recorrido conserva el orden de las páginas cargadas al entrar. Para una apertura directa usa `[key]`. La posición inicial del paginador es 1. Los identificadores pueden ser 0.
- Pasa la sesión a `RecordScreen` o compón una presentación con `useRecord(session)`. Cada sección declara `id`, `title`, `fields` y `render`. El editor entrega `record`, `draft`, `change`, `disabled` y `error(field)`. Proyecta valores independientes e inmutables. Reemplaza listas y objetos al cambiar. Para igualdad profunda declara `equal`.
- Los errores de `ChecksFailed` conservan la ruta de campo. Para otros errores usa `issuesOf`. Una incidencia puede indicar `section`. Los errores sin sección conocida aparecen en la primera. El host puede enfocar el campo con `onFocusError`.
- Pide salir con `session.leave()`, también al interceptar el gesto o botón atrás del host. El callback de salida se ejecuta al confirmar. Un editor propio usa `pending`, `cancel()` y `resolve("save" | "discard")`. Un guardado rechazado conserva el borrador. Una recarga fallida tras elegir descartar conserva el trabajo hasta disponer de la nueva versión. `onSaved` recibe la respuesta confirmada antes de continuar.
- La sesión vive en memoria. El proyecto conserva los borradores que deban sobrevivir a un reinicio. La sesión tampoco ejecuta sincronización remota automática. Los cambios locales se guardan mediante el caso de uso y la política de entrega del módulo.

## Operaciones sobre una selección

```ts
import { RecordBatch } from "@sincpro/mobile/records";

const batch = new RecordBatch<string>();
const archive = (key: string, { signal }: { signal?: AbortSignal }) =>
  customersBoundedContext.execute(new ArchiveCustomer(key), { signal });
await batch.run([...listing.selected], archive, { concurrency: 2 });
```

Conserva el lote entre renders y lee el progreso con `useRecordBatch(batch)`. `cancel()` propaga la señal y frena los siguientes trabajos. `retry(archive)` toma solo los fallidos y omitidos. Comprueba el resultado por elemento antes de reintentar un fallo de negocio. Una operación ya confirmada sigue vigente. La cola durable del módulo cubre trabajos que deben continuar tras cerrar la aplicación.

## Evidencia en Android

Capturas de la historia Edición con datos de ejemplo en Expo Go 58, emulador Android API 36. La selección se comprobó dentro de Storybook. Para probar la edición se montó la misma historia directamente con el tema de Storybook. El equipo 2 pasó de activo a inactivo tras escribir el motivo y elegir Guardar y continuar.

[1. Selección](images/records/mobile-selection.png) · [2. Validación entre secciones](images/records/mobile-validation.png) · [3. Teclado y guardado](images/records/mobile-pending.png) · [4. Confirmación](images/records/mobile-confirm.png) · [5. Ficha siguiente](images/records/mobile-next.png) · [6. Lista actualizada](images/records/mobile-result.png)
