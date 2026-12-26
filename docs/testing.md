# TDD de un módulo móvil

Empieza por el [ejemplo de clientes](../examples/customers/README.md). Sus [cinco pruebas ejecutables](../examples/customers/customers.test.ts) usan las mismas entidades, Commands, Features y definición de registros que la pantalla. Solo cambian los puertos. Las pruebas de Node 26 se pueden ejecutar sin cargar Expo.

## Elegir la prueba

| Qué quieres verificar              | Herramienta                            | Resultado observable                                    |
| ---------------------------------- | -------------------------------------- | ------------------------------------------------------- |
| Una regla del dominio              | Entidad y valores de entrada           | Aceptación, normalización o rechazo                     |
| Un caso de uso                     | `testContext` y `recordingNotifier`    | Respuesta, ejecución fallida, persistencia y avisos     |
| Guardado y navegación              | `RecordSession` sobre el bus de prueba | Borrador, versión, posición y acción pendiente          |
| Consultas, relaciones y conflictos | `MemoryDocumentDatabase` por escenario | Filas, cursor, rollback y versión                       |
| Composición y entrega              | `moduleIssues` y `testDelivery`        | Consumidores, mensajes pendientes, reintentos y efectos |
| Pantallas                          | Storybook o el host en un dispositivo  | Teclado, foco, accesibilidad y navegación               |

## Configurar un escenario

El [contexto de clientes](../examples/customers/infrastructure/framework.ts) declara sus dependencias. [services/index.ts](../examples/customers/services/index.ts) importa las clases decoradas. Importa el contexto desde ese índice para que los casos de uso estén registrados. El siguiente fragmento parte de la carpeta del ejemplo.

```ts
import { recordingNotifier, testContext } from "@sincpro/mobile/testing";
import { MemoryDocumentDatabase } from "@sincpro/mobile/testing/sqlite";
import { Customer } from "./domain/customer";
import { customersBoundedContext } from "./services";

const customers = new MemoryDocumentDatabase().repository(Customer, "customers");
const notifier = recordingNotifier();
const scenario = testContext(customersBoundedContext, { customers, notifier });
```

- Si un puerto aún no se registró, el escenario lo agrega. Si ya tiene un adaptador, lo reemplaza en la copia. Puedes empezar sin inicializar SQLite del teléfono, sin adaptadores ficticios de producción y sin mutar el bus original.
- `fresh()` conserva los servicios y las dependencias omitidas. Las referencias mutables omitidas permanecen compartidas. Reemplázalas por prueba. Si el caso de uso intenta usar un puerto ausente, el cliente informa del registro faltante.
- Ejecuta el Command mediante `scenario.bus.execute(...)` o pasa ese bus a `customerRecords`. Comprueba `started`, `completed`, `failed` y `notifier.notices`. En Node Test registra `t.after(() => scenario.dispose())` para retirar los listeners.
- El módulo del dispositivo usa [otros adaptadores](../examples/customers/device.ts). Importar ese archivo en una prueba de Node cargaría las dependencias nativas.

## Repositorios aislados

Importa `@sincpro/mobile/testing/sqlite` únicamente en Node. Cada base mantiene su registro de repositorios, relaciones y hooks. Usa una instancia por prueba y la misma instancia entre tablas relacionadas. `db.repository` usa el repositorio de documentos del framework. `db.store` entrega el puerto de bajo nivel. Los documentos viven en memoria y las consultas se ejecutan con `node:sqlite` y el SQL compartido. Una transacción fallida revierte los cambios de sus tablas. Para probar eventos inyecta un outbox de prueba. Verifica las migraciones de Expo, los bloqueos de disco y la recuperación tras terminar el proceso en dispositivo.

## Composición y entrega diferida

El [escenario de cola](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/tests/framework/testing.test.ts) declara un Command en `consumes()`, registra su Feature en un bus y devuelve ese bus en `boundedContexts()`. Comprueba primero `moduleIssues(modules)`. Incluye la combinación de módulos activos y compartidos. Se detectan claves y migraciones duplicadas y Commands declarados sin consumidor o con varios.

Crea `testDelivery(modules, { online: false })`, envía el Command mediante `delivery.publisher.send(command)` y comprueba que el efecto aún no ocurrió. Después de `await delivery.setOnline(true)`, verifica el estado del mensaje y vuelve a ejecutar `await delivery.drain()`. El efecto debe ser idempotente. Se utilizan el mismo constructor de Subscriber del kernel, un Publisher y una cola en memoria. El modo offline del escenario pausa toda entrega. Para condiciones por mensaje suministra `ready`.

## Verificación en el repositorio

| Comando                  | Qué comprueba                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make test`              | Suite del framework y ejemplo de clientes contra las fuentes                                                                                              |
| `make typecheck`         | Tipos positivos y usos inválidos que deben fallar                                                                                                         |
| `make build`             | Compilación, [API pública](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/tests/package/public.test.mjs), ejemplo contra dist y contenido de npm |
| `make test-example`      | Repite solo el ejemplo y las pruebas de tipos públicos tras el build                                                                                      |
| `make verify-format`     | Formato, tipos, doctor y Storybook                                                                                                                        |
| `make storybook-bundle`  | Generación del bundle Android con Metro                                                                                                                   |
| `make storybook-android` | Prueba interactiva de las [historias de registros](records.md) en Expo Go compatible                                                                      |
