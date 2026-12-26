# Clientes · módulo de referencia

Este ejemplo parte de un cliente existente y permite buscarlo, renombrarlo y avanzar al siguiente registro. La misma definición alimenta la pantalla y las pruebas con una base temporal. Cada módulo recibe su propio repositorio y su puerto de avisos.

## Ejecutarlo

En el repositorio del framework, con Node 26 y las dependencias instaladas, ejecuta `make test` para probar las fuentes y `make build` para repetir el ejemplo contra el paquete compilado. Después del build puedes ejecutar solo `make test-example`.

En un consumidor con la versión publicada de `@sincpro/mobile`, copia esta carpeta fuera de `app/` y de `node_modules`. Desde la copia, con TypeScript, `@types/node`, `@types/react` y `tsx` como herramientas de desarrollo, ejecuta lo siguiente.

```sh
npx tsc -p tsconfig.json
node --import tsx --test customers.test.ts
```

Se esperan cinco pruebas correctas. No requieren Expo en ejecución. El proyecto debe tener las dependencias del framework, incluyendo `@sincpro/client-framework`, `@sincpro/criteria`, React, React Native y `@sincpro/mobile-ui` compatible con 3.6.0. El archivo [tsconfig.json](tsconfig.json) comprueba la API pública sin aliases al código fuente.

## Recorrido por el módulo

| Si quieres cambiar…                                                 | Empieza aquí                                                                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| La regla de negocio, la entidad o los datos que acepta cada Command | [domain/customer.ts](domain/customer.ts)                                                                                                                            |
| El repositorio o el destino de los avisos                           | [infrastructure/dependencies.ts](infrastructure/dependencies.ts)                                                                                                    |
| Errores esperados y registro de los casos de uso                    | [infrastructure/framework.ts](infrastructure/framework.ts), [services/index.ts](services/index.ts) y [services/customers.feature.ts](services/customers.feature.ts) |
| La proyección editable y la creación de Commands                    | [records.ts](records.ts)                                                                                                                                            |
| La composición por instancia y el origen estable de la lista        | [module.ts](module.ts)                                                                                                                                              |
| Los adaptadores del dispositivo                                     | [device.ts](device.ts)                                                                                                                                              |
| El buscador, los campos y la apertura de la ficha                   | [Customers.tsx](Customers.tsx)                                                                                                                                      |
| Las opciones de un selector con clientes inactivos                  | [extensions.ts](extensions.ts)                                                                                                                                      |
| La versión esperada, los rechazos o el aislamiento                  | [customers.test.ts](customers.test.ts)                                                                                                                              |

## Conectarlo al host

1. Crea una sola instancia con `createCustomersModule()` en la composición del host y añádela a sus módulos activos. Reutiliza el repositorio existente si ya registraste la entidad con `sqliteDocuments`. La base de pruebas se crea por escenario.
2. Tras el bootstrap, pasa esa misma instancia a `Customers` junto con `onBack`. Para ver filas debe haber clientes locales. El ejemplo de Node genera Ana y Beto únicamente en su base temporal.
3. Conserva en el host la salida por gesto, botón físico y cambio de ruta. Si el router controla la ficha, eleva el estado `editor` al host, solicita `editor.leave()` y ejecuta la salida desde el callback de la sesión. La pantalla de ejemplo alterna lista y ficha en memoria.
4. Conserva los nombres de clases en Metro y, si empaquetas el módulo como librería, declara el registro de Features de [services/index.ts](services/index.ts) y sus imports con efectos en `sideEffects`.

La escritura vuelve a leer el cliente, compara la versión mostrada al usuario y guarda el nuevo nombre. Si hay otra escritura entre la lectura y el guardado, el repositorio también verifica la versión. El aviso de éxito se emite después de guardar. La autorización y el alcance por empresa corresponden al proyecto. Este ejemplo asume un único conjunto local de clientes.

Para extenderlo consulta las [recetas](../../docs/extensions.md), la [guía de pruebas](../../docs/testing.md) y las [instrucciones para agentes](../../docs/agents.md).
