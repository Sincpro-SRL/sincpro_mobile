# Cobranza local y servicios intercambiables

[Modelo](model.ts) · [Pantallas](Collections.tsx) · [Pruebas](collections.test.ts) · [Guía de composición](../../docs/composition.md)

`Collection` se abre por pago o por su socio. Quitar una cuota y aprobar se validan contra la versión del mismo agregado. El importe se deriva de las cuotas en centavos. `MemberDetails` compone dos editores con guardados independientes y una cuenta opcional que se consulta al desplegarse.

1. Registrar las tablas del proyecto con sus migraciones. Tras el bootstrap pasar `documentStore(Payment, sqliteDocuments(Payment, "payments"))` y las otras entidades a `localCollections(stores, feed)`. Para probar en Node, `MemoryDocumentDatabase` usa SQLite en memoria. La historia visual usa documentos efímeros.
2. Crear `collections(transport)` una vez por sesión. Pasar `model`, `feed`, `paymentId` y `online` a `Collection`. El host provee `onBack` y, para una lista completa, `onSeeAll`. El ejemplo usa una colección pequeña de líneas propiedad del pago. Para una relación grande usar una consulta paginada desde el repositorio.
3. Para mover la aprobación, inyectar `routeOperations(local, remote, [approvePayment])` y `collections(transport, { approvalRequiresNetwork: true })`. En la prueba el servidor es un doble que actualiza la proyección SQLite. En producción el adaptador debe hacer esa reconciliación y publicar el cambio o mover las lecturas al mismo servidor. Las rutas HTTP de ejemplo son ilustrativas.
4. Ejecutar `make test` en el repositorio. `make build` prueba de nuevo ambos ejemplos como consumidores de `dist`. En `make storybook-android` abrir Framework → Cobranza y revisar Pago, Socio, Sin Red, Cuenta y Sin Cuenta.

El ejemplo no requiere una API de red ni configuración de Odoo.
