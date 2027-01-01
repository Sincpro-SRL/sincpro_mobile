# Cobranza local y servicios intercambiables

[Modelo](model.ts) · [Pantallas](Collections.tsx) · [Pruebas](collections.test.ts) · [Guía de composición](../../docs/composition.md)

`Collection` se abre por pago o por su socio. Quitar una cuota y aprobar se validan contra la versión del mismo agregado. El importe se deriva de las cuotas en centavos. `MemberDetails` compone dos editores con guardados independientes y una cuenta opcional que se consulta al desplegarse.

1. Registrar las tablas del proyecto con sus migraciones. Tras el bootstrap pasar `documentStore(Payment, sqliteDocuments(Payment, "payments"))` y las otras entidades a `collections(stores)`. Para probar en Node, `MemoryDocumentDatabase` usa SQLite en memoria. La historia visual usa documentos efímeros.
2. Crear `collections(stores)` una vez por sesión. Pasar `model`, `feed`, `paymentId` y `online` a `Collection`. El host provee `onBack` y, para una lista completa, `onSeeAll`. El ejemplo usa una colección pequeña de líneas propiedad del pago. Para una relación grande usar una consulta paginada desde el repositorio.
3. Para aprobar por servidor, usar `collections(stores, { client })`. El Feature llama a `client.approvePayment` con la clave de idempotencia. El cliente de la prueba actualiza la proyección SQLite. En producción el adaptador del proyecto debe reconciliarla antes de refrescar la ficha.
4. Ejecutar `make test` en el repositorio. `make build` prueba de nuevo ambos ejemplos como consumidores de `dist`. En `make storybook-android` abrir Framework → Cobranza y revisar Pago, Socio, Sin Red, Cuenta y Sin Cuenta.

El ejemplo no requiere una API de red ni configuración de Odoo.

## Cuotas con SQLite o un servicio

El host compone el modelo una vez después del bootstrap. Para SQLite usa `createInstallments()` de [installments.ts](installments.ts). Para un servicio implementa `InstallmentService` y usa `serviceInstallments(service)` de [service-installments.ts](service-installments.ts). La integración del ejemplo con el servicio se prueba con un doble en memoria.

[InstallmentList e InstallmentForm](InstallmentScreens.tsx) son las mismas plantillas para ambos orígenes. El host mantiene la navegación. La lista admite un `asked` de Criteria y conserva el tipo de la clave. Al abrir, el host crea una sesión y la entrega a la ficha. Al salir recarga la lista si corresponde.

```tsx
const session = new RecordSession(view.records, trail, onBack);
await session.open(key);
return <InstallmentForm session={session} model={view.model} />;
```

El fragmento muestra la transición entre el callback del host y el render de la ficha. La creación y apertura de la sesión se hacen fuera del render. El número de cuota debe ser único y estable dentro del alcance de lectura de la caja. En el repositorio de Mobile, `tests/types/installments.tsx` comprueba las dos composiciones y `tests/services/installments.test.ts` verifica identidad, filtros, paginación y edición.

### El modelo de la pantalla

En MVC y MVVM, `InstallmentModel` describe la cuota que consume la interfaz. `view.model(row)` proyecta la instancia del ORM o el DTO a los mismos campos. La clave puede ser el número cero o una cadena. La lista y el editor mantienen el registro original, con su versión y sus métodos. La pantalla edita únicamente el concepto.

`view.byConcept("Febrero")` expresa el mismo filtro desde el host. Cada origen conoce su propio campo de Criteria y ordena también por su clave. La sesión pasa cada escritura por el caso de uso correspondiente. El ejemplo funciona con Client 4 publicado sin incorporar dependencias de un paquete en borrador.
