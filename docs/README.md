# Documentation

Engineering documentation for `@sincpro/mobile`. The root [`README.md`](../README.md) is
the product overview and summary; these documents go deep on specific subsystems, with
component + sequence diagrams and the rationale behind each decision.

## Desarrollo de módulos

- [Perfiles de ejecución, transacciones y tareas](offline-runtime.md)
- [Importes exactos y totales en SQLite](sqlite-amounts.md)
- [Compositor opcional, navegación y estado por sesión](composer.md)
- [Ejemplo ejecutable de clientes](../examples/customers/README.md)
- [Guía para agentes y revisores](agents.md)
- [Recetas de extensión](extensions.md)
- [Fichas con varias entidades, backend local y entrega offline](composition.md)
- [Muchos y uno: la misma lista y la misma ficha sobre cualquier dato](collection-and-record.md)
- [Listados, fichas, validación y lotes](records.md)
- [TDD, dependencias aisladas, repositorios y cola](testing.md)

## Architecture

- [**architecture-core.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/architecture-core.md) — the core, and which part of the
  client already comes from `@sincpro/client-framework`. Almost-ORM (`DBCursor`,
  `@mapped`), event-sourced entities, default repositories, `EventBus` + `QueueProcessor`,
  cron, and the AppShell → Orchestrator → Kernel boot.
- [**architecture-telemetry.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/architecture-telemetry.md) — telemetry (OpenTelemetry +
  Loki): the component pipeline, event-driven delivery, and bounded offline retention.
- [**architecture-consumer.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/architecture-consumer.md) — recommended structure for a
  consumer app: adapters, services (use cases / workflows), ui, and subscribers.
- [**prd/PRD_01_feature-y-application-service.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/prd/PRD_01_feature-y-application-service.md)
  — `Feature` and `ApplicationService` of 1.x (a public method is a span). Superseded in 2.0
  by `@sincpro/client-framework`'s, run through a `BoundedContext`.
- [**prd/PRD_02_cadena-del-evento.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/prd/PRD_02_cadena-del-evento.md)
  — correlation, causation and the queue: the first cut of SP-2026-1065.
- [**prd/PRD_03_orm-y-base-de-datos.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/prd/PRD_03_orm-y-base-de-datos.md)
  — SP-2026-1072. The document store: one unit of work, named migrations,
  criteria on promoted columns.
- [**prd/PRD_04_comunicacion-y-adapters.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/prd/PRD_04_comunicacion-y-adapters.md)
  — SP-2026-1068. The Odoo port, and a page download that commits with its fact.
- [**prd/PRD_05_eventos-y-event-store.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/prd/PRD_05_eventos-y-event-store.md)
  — SP-2026-1065. The fact, the delivery and the chain, against the Python
  framework.

## Reference

- [**GOTCHAS.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/GOTCHAS.md) — runtime/dependency/UI traps (symptom → cause → fix). Read
  this when something behaves strangely.

## Historical (analysis, not living docs)

- [**analysis/FRAMEWORK_ROADMAP.md**](https://github.com/Sincpro-SRL/sincpro_mobile/blob/main/docs/analysis/FRAMEWORK_ROADMAP.md) — the original phased
  plan for the core platform. Kept for context; not the current state of the code.
