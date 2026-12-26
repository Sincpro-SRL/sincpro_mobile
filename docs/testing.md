# TDD de un módulo móvil

Empieza por un ejemplo que falle al ejecutar el Command del proyecto. Implementa el caso de uso, verifica el estado observable y conecta la pantalla cuando el contrato pase. En Node 26 se pueden importar las entradas compiladas de registros, pruebas y entidades sin Metro. El [test del paquete](../tests/package/public.test.mjs) funciona sin los stubs nativos internos.

## Probar el caso de uso

Este ejemplo supone que el módulo recibe un repositorio de clientes y un puerto de avisos. Sustituye los nombres por las dependencias del bounded context del proyecto.

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { recordingNotifier, testContext } from "@sincpro/mobile/testing";
import { MemoryDocumentDatabase } from "@sincpro/mobile/testing/sqlite";

test("renombrar confirma la nueva versión y avisa una vez", async (t) => {
  const db = new MemoryDocumentDatabase();
  const customers = db.repository(Customer, "customers");
  const notifier = recordingNotifier();
  const scenario = testContext(customersBoundedContext, { customers, notifier });
  t.after(() => scenario.dispose());
  const row = Customer.obj<Customer>({ name: "Ana" });
  await customers.save([row]);
  const version = row.version;
  await scenario.bus.execute(new RenameCustomer(row.uuid, version, "Andrea"));
  const saved = await customers.get(row.uuid);
  assert.equal(saved?.name, "Andrea");
  assert.equal(saved?.version, version + 1);
  assert.equal(scenario.completed.length, 1);
  assert.equal(notifier.notices.length, 1);
});
```

`testContext` usa `fresh()` del cliente. Conserva los servicios registrados y reemplaza las dependencias indicadas. Las referencias sin reemplazar siguen compartidas. Inyecta los puertos con estado en cada prueba y evita inicializar el shell de la app. `started`, `completed` y `failed` registran las ejecuciones del bus y `dispose()` retira los listeners.

La entrada `@sincpro/mobile/testing/sqlite` es exclusiva de Node. Cada base tiene su propio registro de repositorios, relaciones y hooks. `db.repository` usa el repositorio de documentos del framework. `db.store` entrega el puerto de bajo nivel. Los documentos viven en memoria y las consultas se ejecutan con `node:sqlite` y el SQL compartido. Una transacción fallida revierte los cambios de todas sus tablas. Para probar entrega de eventos inyecta un outbox de prueba. Las migraciones de Expo, los bloqueos de disco y la recuperación tras terminar el proceso requieren pruebas en dispositivo.

## Composición y entrega diferida

```ts
import { moduleIssues, testDelivery } from "@sincpro/mobile/testing";

const modules = [new CustomersModule(scenario.bus)];
assert.deepEqual(moduleIssues(modules), []);
const delivery = testDelivery(modules, { online: false });
await delivery.publisher.send(new SyncCustomer(id));
assert.equal(delivery.store.messages.length, 1);
await delivery.setOnline(true);
assert.equal(delivery.store.messages[0].state, "delivered");
```

Incluye los módulos compartidos de la combinación activa. `moduleIssues` detecta claves y migraciones duplicadas y Commands declarados en `consumes()` sin consumidor o con varios. El escenario emplea el mismo constructor de Subscriber del kernel, un Publisher y una cola en memoria. `online: false` pausa toda la entrega. Para aplicar condiciones por mensaje suministra `ready`. Prueba también fallos y reentregas, con identificadores de efecto idempotentes.

## Verificación en este repositorio

| Comando                 | Evidencia                                                                                                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make test`             | [Casos de uso y cola](../tests/framework/testing.test.ts), [sesiones y lotes](../tests/framework/records.test.ts), [lecturas locales](../tests/services/generic_entity_reads.test.ts) y regresión del core |
| `make build`            | Compilación y consumo de las entradas públicas desde Node                                                                                                                                                  |
| `make verify-format`    | Formato, tipos, doctor y tipos de Storybook                                                                                                                                                                |
| `make storybook-bundle` | Resolución de imports y generación del bundle Android con Metro                                                                                                                                            |
| `make storybook`        | Ejecución interactiva de las [historias de registros](records.md) en un cliente nativo compatible                                                                                                          |
