# Extender un módulo de registros

Parte del [módulo de clientes](../examples/customers/README.md). Cada cambio conserva la misma sesión salvo cuando cambia el alcance de datos.

## Elegir la fuente

| Necesidad                                  | Punto de extensión                                                                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entidad local con lecturas estándar        | [localRecords y scope](records.md) con clave coherente con `DEFAULT_GET_ID()`                                                                               |
| Consulta propia o proyección remota        | [defineRecords](../examples/customers/records.ts) con `get` y `search` que devuelven Commands                                                               |
| Lectura y escritura en servicios distintos | `readBus` para las consultas y `bus` para guardar                                                                                                           |
| Otra implementación del repositorio        | Pasa una implementación del [puerto de clientes](../examples/customers/infrastructure/dependencies.ts) a [CustomersModule](../examples/customers/module.ts) |
| Comportamiento de UI propio                | `useListing`, `useRecord` y `useRecordBatch` con controles del DS                                                                                           |

Crea la fuente una vez por módulo o alcance. Los filtros de lista se suman a la consulta. Un selector, la lectura directa y la escritura también deben respetar el acceso del usuario. Aplica los permisos en los casos de uso.

## Agregar un selector

La función [customerChoices](../examples/customers/extensions.ts) usa `module.records.lookup` para buscar por nombre, limitar a diez opciones y mostrar los inactivos deshabilitados. La identidad de cada opción viene de `records.key`. La prueba comprueba el valor, el texto y el estado de la opción. Si el dominio prohíbe elegir un inactivo, vuelve a comprobarlo al ejecutar el Command.

## Agregar campos y secciones

Extrae las secciones con `satisfies RecordScreenProps<Customer, string, CustomerDraft>["sections"]` como en [Customers.tsx](../examples/customers/Customers.tsx). Para declarar exclusivamente los metadatos de una sección usa `RecordSection<Draft>`. El editor infiere el tipo del borrador desde la sesión.

```ts
import type { RecordSection } from "@sincpro/mobile/ui/records";

type Draft = { address?: { city: string }; lines: readonly { qty: number }[] };
const panels = [
  { id: "contact", title: "Contacto", fields: ["address.city"] },
  { id: "items", title: "Líneas", fields: ["lines"] },
  { id: "first", title: "Primera línea", fields: ["lines.0.qty"] },
] satisfies readonly RecordSection<Draft>[];
```

`fields` y `error(path)` admiten rutas de hasta seis segmentos, incluidos índices numéricos. Para modelos más profundos declara la propiedad contenedora. Los errores de negocio pueden tener identificadores externos. Una sección explícita válida gana. Después se busca la ruta más específica, subiendo por segmentos. Así, `lines.0.qty` llega a la tercera sección y `lines.1.qty` a la segunda. Si dos secciones declaran la misma ruta gana la primera. Un error sin destino se muestra en la primera sección. Los identificadores de sección deben ser únicos.

## Personalizar el guardado

- `draft` proyecta los datos editables. Si una propiedad es una colección, crea valores independientes y cambia la colección completa. La comparación predeterminada es superficial. Con `equal` puedes comparar importes normalizados o identificadores de filas.
- `validate` anticipa errores locales. El caso de uso mantiene las reglas de negocio. `ChecksFailed` se traduce a campos automáticamente. Si implementas `issuesOf`, asumes toda la traducción, incluidas las excepciones que quieras conservar.
- `save(original, draft)` construye un Command que recibe la versión original y devuelve la entidad confirmada. Revisa [UpdateCustomer](../examples/customers/services/customers.feature.ts) y el [caso de conflicto](../examples/customers/customers.test.ts). Ante un conflicto pide recargar. La sesión conserva la edición hasta que llegue una lectura válida.
- Si tu API devuelve solo un acuse, haz que el caso de uso obtenga la entidad confirmada antes de responder. Para tareas diferidas define qué significa confirmar localmente y cómo el módulo procesa reintentos de la cola.

## Cambiar la presentación o navegación

`RecordList` entrega cada entidad y sus acciones a la función que renderiza la fila. Para una ficha propia suscríbete con `useRecord(session)` y usa `session.change(patch)`. El host puede abrir desde un enlace con un recorrido de una clave. Intercepta la salida con `session.leave()`. Resuelve `pending` con `resolve("save")`, `resolve("discard")` o `cancel()`. Si el host necesita el registro confirmado, pasa el mismo callback a `save(onSaved)` y `resolve("save", onSaved)`. Reserva la navegación final para `onLeave`.

Lee la [guía de pruebas](testing.md) antes de sustituir adaptadores o simular la entrega offline.
