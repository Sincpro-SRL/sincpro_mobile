# Pantallas y módulos a medida

Una app puede usar solo el DS, un servicio, una ficha o una composición completa. El host conserva sus rutas, navegación nativa, identidad, permisos y presentación. Todo lo que sigue se distribuye en `@sincpro/mobile`. No requiere instalar un router ni modificar el DS.

| Necesidad                                                | Punto de entrada                                                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Una pantalla totalmente propia                           | Componente propio con sus props y los controles que elija el proyecto                     |
| Una lista, selección o borrador                          | [Registros](records.md) y [composición de fichas](composition.md)                         |
| Estado compartido entre pantallas, sin registro de rutas | `createRuntime`, opcionalmente `RuntimeProvider`                                          |
| Paquetes que aportan pantallas, menús o acciones         | `createMobileComposer` y `MobileModule`                                                   |
| Una vista incluida en una ruta del host                  | `visit.props(referencia)` con render propio o `ScreenOutlet` con el componente registrado |
| Pruebas sin React Native                                 | `memoryRouter` desde `@sincpro/mobile/testing`                                            |

## Ruta de lectura

En [modules.ts](../examples/composer/modules.ts) el equipo de cobranza publica la referencia `payment` y el punto de extensión `receiptTools`. Dispositivos ofrece una acción para elegir impresora. El host puede omitir ese módulo o activarlo según la sesión. En [Screens.tsx](../examples/composer/Screens.tsx) la parada tiene diseño propio y lee dos entidades mediante hooks. El detalle reutiliza la ficha de [cobranza](../examples/collections/Collections.tsx). La selección se guarda por sesión. La lista de impresoras está simulada. Conectar o imprimir en un dispositivo real requiere el Command del proyecto.

## Empezar solo con estado

```ts
import { createRuntime, defineState } from "@sincpro/mobile/composer";

const selected = defineState<readonly string[]>("orders.selected", () => []);
const runtime = createRuntime();
const stop = runtime.subscribe(selected, () => console.log(runtime.get(selected)));
runtime.update(selected, (previous) => [...previous, "order-42"]);
stop();
runtime.dispose();
```

Crear el runtime una vez por sesión y empresa. Cada clave es un objeto exportado una vez por su módulo. El nombre sirve de descripción. La función inicial debe ser pura y crear datos propios de esa sesión. Reemplazar objetos al cambiarlos. Las notificaciones comparan con `Object.is`. Si el valor es un store como `RecordSelection`, escuchar el propio store para cambios internos. Para lecturas derivadas, conservar el lector de `runtime.select(() => ...)` y suscribirse con `runtime.watch`.

El host crea las dependencias de IO después del bootstrap. Puede inyectar `createRuntime({ changes: feed })` para compartir avisos entre sus servicios y `useRecordWorkspace(runtime.changes)`. Crear un workspace por pantalla, sin compartir borradores entre fichas independientes. Los providers no son dueños del runtime. Desmontar el árbol anterior y llamar a `runtime.dispose()` al cerrar o cambiar la sesión. Usar `runtime.signal` para cancelar listeners, lecturas y recursos de sesión. Un estado de UI en memoria se pierde al terminar el proceso. Para datos durables usar repositorios, migraciones y cola.

## Publicar pantallas

```ts
import {
  createMobileComposer,
  createRuntime,
  defineScreen,
  defineState,
} from "@sincpro/mobile/composer";
import { memoryRouter } from "@sincpro/mobile/testing";

const enabled = defineState("tickets.enabled", () => true);
const ticket = defineScreen<{ id: string }>("tickets.detail", {
  decode(raw) {
    if (typeof raw !== "string" || !raw.trim()) throw new Error("Ticket inválido");
    return { id: raw };
  },
  allowed: (runtime) => runtime.get(enabled),
});

const runtime = createRuntime();
const router = memoryRouter();
const composer = createMobileComposer({
  runtime,
  router,
  modules: [
    {
      id: "tickets",
      screens: [ticket.bind()],
      menu: [
        ticket.item({
          id: "lastTicket",
          group: "tabs",
          label: "Último ticket",
          params: { id: "94" },
        }),
      ],
    },
  ],
});

const visit = composer.open(ticket, { id: "94" });
const { params, cancel } = visit.props(ticket);
console.log(params.id);
cancel();
runtime.dispose();
```

- Un `DomainModule` registra repositorios, migraciones, buses y crons en el kernel. Un `MobileModule` describe la UI. El host decide cómo combinarlos. Activar el segundo no instala código, migra tablas ni otorga permisos.
- Publicar las referencias en un archivo de contratos del módulo. Las demás partes importan esas referencias, sin importar la implementación visual. Usar ids estables y únicos. `screen.bind(Componente)` admite una vista normal o `React.lazy`. Con `screen.bind()` el host renderiza manualmente con `visit.props(screen)`.
- Un módulo puede aportar únicamente extensiones. Declarar `extensionPoint<T>` en el módulo dueño del contrato. `recordPoint` comparte el mismo mecanismo. `composer.collect(point)` resuelve `before` y `after`, descarta aportes de otros puntos y detecta ciclos o ids repetidos. Las referencias a módulos ausentes se ignoran al ordenar.
- `enabled(runtime)` controla el módulo. `allowed(runtime, params)` controla una pantalla. Usar predicados síncronos, puros y basados en estado del runtime. Cuando se revoca el acceso las visitas afectadas se cancelan. Volver a validar autorización, versión y pertenencia a la cuenta en los casos de uso.
- En React importar `ComposerProvider`, `ScreenOutlet`, `useComposer`, `useRuntime`, `useRuntimeState`, `useMenu` y `useContributions` desde `@sincpro/mobile/ui/composer`. El provider incluye el runtime y se coloca dentro del árbol del host. Usar `useMenu("tabs")` o grupos propios. El host presenta botones, pestañas o menús mediante `item.open()`.

## Navegación con el router del proyecto

Implementar `MobileRouter` con dos callbacks síncronos. `present(visit)` pide al host mostrar una pantalla. `dismiss(visit)` pide retirar esa visita concreta, incluso si otra se abrió después. Si el host rechaza la operación debe lanzar un error. Almacenar solo `visit.key` en el historial interno. `presentation` es una sugerencia abierta para el host. Puede ser una ficha, un panel en tablet o una selección sobre la Sheet del proyecto.

El [adaptador de rutas por archivo](../examples/composer/routes.ts) ejemplifica un host Expo Router. El host define su archivo `app/(private)/visit/[visit].tsx` y traduce `push` a su router. El parámetro `visit` permite buscar `composer.find(key)` y montar `<ScreenOutlet visit={current} />` bajo el provider. Si la visita ya no existe, salir a un destino seguro. Implementar `close(key)` comprobando qué visita se retira. Un `back()` incondicional puede cerrar la pantalla equivocada. Un host con navegación programática puede enviar la visita directamente a su propio contenedor. Ninguno de los dos requiere rutas en las librerías.

1. Para eventos internos usar `composer.open(referencia, params)`. Para enlaces externos, el host valida origen y ruta, extrae el valor una vez y llama a `composer.openLink(id, raw)`. Solo las pantallas con `decode` admiten enlaces. Los ids de visita son efímeros y privados. En arranque en frío abrir una referencia pública nueva.
2. Para esperar un resultado usar `await composer.pick(referencia, params, { signal })`. `finish(valor)` cierra y devuelve el resultado. `cancel()`, el aborto del llamador y la retirada nativa devuelven `undefined`. Reservar ese valor para cancelación. El resultado se entrega al retornar los callbacks síncronos `present` y `dismiss`, si el acceso sigue vigente. El router puede completar la transición nativa después. Para encadenar un gesto o una animación, esperar el evento de finalización del navegador del host. Si la ruta ya se retiró durante la apertura, el selector se cancela sin repetir el cierre. Un fallo del adaptador rechaza la promesa. La señal de una visita se cancela al cerrarla.
3. En un editor interceptar la salida antes de quitar la ruta y usar `workspace.request(() => visit.cancel())`. El guard resuelve borradores según la [guía de fichas](composition.md). Una salida ya autorizada no debe volver a interceptarse. Si el host ya retiró la visita, llamar una sola vez a `visit.removed()` para cancelar el resultado sin pedir otro retroceso. Perder el foco o desmontar un componente temporalmente no implica retirar su ruta.
4. Para un flujo que sobreviva al cierre de la app guardar el estado de negocio y reabrir por referencia. El compositor no persiste promesas ni descarga paquetes de terceros.

## Revocación durante una acción

Para una ficha que puede perder acceso durante un cobro, crear un `RecordActionScope(runtime.signal)` por pago y cuenta. Reutilizar esa instancia al volver a abrir el mismo pago. Cada visita sigue creando su propio workspace. El ejemplo de [cobranza](../examples/composer/modules.ts) mantiene un mapa de ámbitos por id durante la sesión y [lo entrega a la ficha](../examples/composer/Screens.tsx).

```ts
import type { MobileRuntime } from "@sincpro/mobile/composer";
import { RecordActionScope, RecordWorkspace } from "@sincpro/mobile/records";

export function paymentFlow(runtime: MobileRuntime) {
  const actions = new RecordActionScope(runtime.signal);
  return () => new RecordWorkspace(runtime.changes, actions);
}
```

Llamar una vez a `paymentFlow` por flujo y conservar la función fuera de la vista. En React pasar el mismo ámbito como segundo argumento de `useRecordWorkspace(runtime.changes, actions)`. Omitirlo conserva el seguimiento local de cada pantalla. Al salir, liberar el workspace imperativo con `dispose()`. El hook lo libera al desmontar.

- Mientras corre `workspace.run`, el bloqueo por entidad y clave alcanza a todas las visitas del ámbito. Solo la visita que inició la acción espera al salir. Las demás pueden volver atrás y mantienen su propio control de borradores. El workspace publica los destinos de una acción exitosa en el canal original mientras la cuenta siga activa. Una acción con `run` debe declarar `affects` si su servicio no anuncia la escritura. Una acción con `command` anuncia por defecto su registro salvo que la vista indique `announcesWrites: true`. Los servicios que publican cambios deben compartir ese canal y evitar avisos duplicados.
- Ante un conflicto, las otras visitas activas vuelven a leer la ficha limpia. Si hay cambios locales, la ficha conserva el borrador y se marca como desactualizada. La lectura se aplaza hasta que el borrador quede limpio. En la lista que lanzó la acción y en las demás visitas del ámbito, `watchOffers` invalida las acciones de la fila afectada y `watch` solicita recargar la lista de esa entidad. El conflicto local distingue claves numéricas y de texto. Los avisos del canal compartido siguen usando claves de texto. El conflicto no anuncia una escritura en el canal compartido.
- Un fallo queda en `workspace.snapshot().problems` aunque la acción termine sin pantalla abierta. El banner integrado permite descartarlo. Un reintento exitoso de la misma acción lo retira. Conservar la definición de `recordAction` para mantener su identidad entre visitas. Verificar un resultado incierto con el servicio antes de reintentar.
- Compartir un ámbito solo entre vistas autorizadas a ver los mismos avisos. Conserva la clave, el grupo, la etiqueta y la clasificación del fallo. Evitar datos sensibles en esos campos. Omite el error crudo y el detalle del servidor. Cerrar la cuenta borra bloqueos y avisos. La revocación de una visita no cancela un Command ya enviado.
- Para sobrevivir al cierre del proceso, usar una clave de idempotencia y [entrega durable](composition.md). El ámbito vive en memoria.

## Revocación con un editor abierto

La pérdida de acceso cierra la vista incluso con cambios pendientes. Si la política de la app permite recuperar borradores durante esa misma sesión, registrar `onRevoke` desde la pantalla. El callback se ejecuta de forma síncrona antes de abortar la visita. Devolver la función de desuscripción desde el efecto de React. El cierre normal y `runtime.dispose()` omiten esta recuperación. Si la política requiere eliminar los datos al revocar el acceso, omitir el callback.

Si ya empezó una escritura, conservar el resultado de `session.captureDraft` fuera de la pantalla. La proyección copia en ese instante únicamente los campos autorizados. La promesa queda asociada al intento en curso aunque se desmonte el editor o se inicie otro guardado. Usar la señal del runtime de la cuenta. La señal de la visita se cancela al cerrar la vista y perdería precisamente la recuperación que se necesita.

El [ejemplo ejecutable de recuperación](../examples/composer/recovery.ts) incluye `keepCustomerDraft` y `reopen`. Durante `session.open(id)`, el cierre de la visita o de la cuenta llama a `session.leave()`. Así se aborta la señal que recibe el adaptador de lectura. El bloque `finally` retira ambos listeners incluso en caso de error. Los adaptadores deben respetar la señal para interrumpir el trabajo subyacente. Una respuesta tardía se descarta.

Usar una sesión nueva al reabrir. Si se usa `useRecordBlock`, esperar la recuperación en el contenedor antes de montar al hijo que inicia la lectura. Comprobar acceso y versión tras la espera. No volver a ejecutar el guardado automáticamente.

| Resultado   | Acción al volver                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `saved`     | La escritura terminó con éxito. Mostrar la lectura nueva sin restaurar encima el borrador.                                     |
| `draft`     | Hay cambios locales. Comparar la versión y ofrecer recuperar los campos.                                                       |
| `failed`    | Revisar `kind` y `draft`. Ante un conflicto, reconciliar. Si el resultado remoto es incierto, verificarlo antes de reintentar. |
| `undefined` | No hay cambios que rescatar o se canceló la recuperación. Al cerrar la cuenta, salir del flujo sin leer.                       |

Llamar a `clearRecovery()` del resultado de `reopen` al guardar o descartar. Solo elimina la copia si aún es la misma promesa. Si pueden coexistir varios borradores del mismo cliente, incluir la identidad del flujo en la clave. Cancelar la recuperación no revierte una escritura que ya comenzó. El seguimiento vive en memoria. Para recuperar el resultado después de reiniciar el proceso, usar la [entrega durable](composition.md).

## Pruebas

Ejecutar `make test` y `make build` en el framework. Las [pruebas del consumidor](../examples/composer/composer.test.ts) usan el mismo contrato con un router en memoria y el adaptador de rutas. En `make storybook-android` abrir **Framework / Cobranza / Modulos**, activar impresión, elegir la impresora móvil, abrir la cobranza, aprobar el pago local y volver. La parada muestra el nuevo estado del pago y conserva la elección. Al desactivar el módulo desaparece su acción.
