# Guía de implementación para agentes y revisores

Usa esta guía para trabajar sobre un módulo consumidor. Lee primero las instrucciones del repositorio de destino y sus versiones instaladas. La [referencia de clientes](../examples/customers/README.md) muestra un módulo entero. Sus nombres y reglas pertenecen al ejemplo.

## Antes de editar

- Conserva el router, el diseño y los stores del consumidor. Si varios módulos publican pantallas o necesitan estado compartido, consulta el [compositor opcional](composer.md). Prueba primero con `memoryRouter`. El DS y las fichas siguen disponibles por separado.
- Identifica la entidad, su clave natural o UUID, la versión que espera el Command y quién aplica permisos. Localiza el bounded context que ya atiende la operación y los adaptadores registrados. Evita un segundo registro para la misma entidad.
- Elige la intervención más pequeña. Para lecturas locales genéricas usa `localRecords` desde `@sincpro/mobile/ui/records`. Para proyecciones y Commands propios usa `defineRecords` desde `@sincpro/mobile/records`. Para una presentación distinta puedes conservar `RecordSession` y los hooks.
- Comprueba qué capa te han pedido modificar. La app compone rutas e identidad, el módulo define las reglas, el framework coordina y el DS presenta. Usa los paquetes publicados que declara el consumidor.

## Ciclo TDD

1. Reproduce el problema con una prueba del contrato observable en [customers.test.ts](../examples/customers/customers.test.ts). Para el proyecto real escribe la prueba equivalente en su suite.
2. Crea un escenario con `testContext` y dependencias por prueba. Declara los reemplazos de los puertos mutables y verifica que el bus original queda intacto. Importa `@sincpro/mobile/testing/sqlite` solo en Node. Cierra los listeners con `t.after(() => scenario.dispose())`.
3. Implementa la regla en el dominio o en un Feature y ejecútala mediante un Command. El servidor o el caso de uso debe aplicar la regla si se omite el formulario. Conserva el tipo de fallo y la versión que vio el usuario.
4. Conecta el editor usando [records.ts](../examples/customers/records.ts) y [Customers.tsx](../examples/customers/Customers.tsx). Comprueba la inferencia de `fields`, `error` y `change`. Conserva la instancia original y crea un borrador de datos independientes. Actualiza valores anidados de forma inmutable.
5. Verifica el caso feliz y los rechazos. Un guardado fallido conserva el borrador, mantiene la ficha y evita el aviso de éxito. Un cambio de sesión o empresa requiere descartar el estado de la instancia anterior.
6. Ejecuta los comandos del proyecto. En este framework se usan `make test`, `make build` y `make verify-format`. Si modificaste UX, comprueba teclado, CTA, salida con cambios, error y reintento en la plataforma afectada. Informa por separado qué ejecutaste y qué quedó pendiente.

## Ejemplo de tarea acotada

> Agrega el campo de contacto al módulo de clientes. Mantén la autorización actual, valida en el caso de uso y muestra el error en la sección de contacto. Escribe primero una prueba de rechazo y otra que confirme el guardado. Reutiliza la sesión y el origen de datos existentes. Documenta si cambia el esquema y demuestra qué ocurre ante una edición concurrente.

Consulta [registros](records.md), [composición y backend local](composition.md), [extensiones](extensions.md) y [pruebas](testing.md). Si solo tienes el paquete instalado, estas guías están en `node_modules/@sincpro/mobile/docs/` y el módulo completo en `node_modules/@sincpro/mobile/examples/customers/`.
