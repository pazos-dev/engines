# WorkOrder — motor de órdenes de trabajo

Documento de sesión de la tarea T9 del plan maestro `odd/tasks/erp-modular.md`: motor de órdenes de
trabajo para servicios técnicos en `engines/workorder` con `@pazos-dev/workorder-core` y
`@pazos-dev/workorder-postgres`. Estado: plan escrito; el detalle fino se cierra antes de T9.1 (ver
`## Abiertos`).

## Cómo retomar

- Tarea **T9** · Spec **S17** · Fase 5 · depende de T2 (convenciones), T3 (Party opaco, opcional para
  datos de cliente) y T6 (Inventory para repuestos).
- Superficie de edición: `engines/workorder/**`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro; cliente,
  equipo, servicios y repuestos se referencian por ids opacos y snapshots (D1).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S17** — WorkOrder — órdenes de trabajo:
  > "**WorkOrder — Órdenes de trabajo**"
  > "Prioridad alta para servicios técnicos"
  > "Trabajos, tareas, técnicos, materiales, diagnósticos, equipos y seguimiento."

## Decisiones heredadas del plan maestro

- **D1** — Monolito modular; ids opacos y snapshots, sin imports entre motores.
- **D2** — Multiempresa por ámbito de adaptador con RLS forzado; `companyId` nunca en DTOs de negocio;
  `actorId` opaco para auditoría.
- **D3** — Si el WorkOrder guarda algún importe (estimado/presupuesto) usa `@pazos-dev/money`; los
  precios de servicios y repuestos pertenecen a Pricing/Billing (este motor referencia `sellableId`
  opaco).
- **D12** — El reclamo de garantía y su resolución referencian `workOrderId` opaco; el motor de
  garantías no ejecuta el trabajo técnico.
- **D16** — Superficie exclusiva `engines/workorder/**`.
- **D17** — Migraciones versionadas y tests de concurrencia/idempotencia.

## Modelo y contrato

- **`WorkOrder`** — orden inmutable con identidad opaca, número/secuencia por empresa (definir si
  aplica), estados y transiciones permitidas; cliente `partyId` opaco; equipo con snapshot (marca,
  modelo, identificación/serie, descripción, accesorios; ver `## Abiertos`); diagnóstico; fecha de
  recepción/cierre; prioridad opcional.
- **Tareas y técnicos** — tareas del trabajo con estado y descripción; asignación de técnico por
  `actorId` opaco (Identity no se conoce). Historial de cambios de estado/técnico.
- **Líneas de servicio** — referencia `serviceId`/`ServiceVariant.id` opaca del catálogo y snapshot
  del nombre/atributos al crear la línea; cantidad; estimación de tiempo si aplica; sin precio
  propio (lo resuelve Pricing/Billing en el host). El host puede generar una factura de venta a
  partir de la orden.
- **Repuestos** — línea con `articleId`/`sellableId` opaco y cantidad; el consumo real lo pide el host
  a Inventory por puerto; el motor no descuenta stock.
- **Diagnóstico y seguimiento** — texto/estructura de diagnóstico, notas con autor (`actorId`),
  adjuntos referenciados por ids opacos de Documents (no almacena archivos).
- **Vínculos opacos** — `warrantyClaimId`/`warrantyId` (Warranty), `sourceDocumentId`/`invoiceId`
  (Billing) y `partyId` (Party) son ids opacos sin validación contra otro motor.
- **Puertos** — `WorkOrderRepository`; puerto de consumo de repuestos inyectado por el host si se
  registra el movimiento desde la orden (o el host lo coordina fuera).
- **Outbox** — si WorkOrder produce eventos (cierre de orden, consumo de repuestos), sigue
  `docs/outbox-inbox.md`.

## Invariantes

- Solo transiciones de estado válidas y registradas; una orden cerrada no se edita salvo reapertura
  explícita con motivo (definir).
- Snapshot de cliente y equipo al crear la orden/línea: cambios posteriores del maestro no reescriben
  la orden.
- Sin cálculo de precios, impuestos ni stock dentro del motor: referencias opacas y cantidades.
- Repuestos consumidos: registro idempotente por orden/línea; reintento no duplica solicitud.
- Multiempresa con RLS; `actorId` opaco en auditoría de asignaciones/cambios.

## Fuera de alcance

Precios/plata (Pricing/Billing); stock (Inventory); garantías y reclamos (Warranty); archivos y PDFs
(Documents); usuarios, permisos y técnicos reales (Identity); presupuestos comerciales complejos
(Orders en Billing o posterior); agenda/turnos; inventario de herramientas.

## Adaptador Postgres

- Schema `workorder`, migraciones `up`/`down`, RLS `ENABLE` + `FORCE` + `USING`/`WITH CHECK` (D2);
  tablas de órdenes, tareas, líneas, eventos de estado, historial/auditoría; `company_id` en todas.
- Adaptador en memoria con paridad de contrato; tests de transiciones de estado, snapshot, asignación
  y aislamiento.

## Tasks

- **T9.1** · S17 · worker · `feat(workorder): scaffold workorder engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- **T9.2** · S17 · worker · `feat(workorder): add work order aggregate and snapshots` — orden,
  estados/transiciones, cliente y equipo snapshot, tareas, líneas de servicio/repuestos con ids
  opacos, errores y tests.
- **T9.3** · S17 · worker · `feat(workorder): add commands, queries and memory adapter` — alta,
  asignación de técnico, diagnóstico, cambio de estado, consumo de repuestos, consultas con cursor;
  tests de contrato.
- **T9.4** · S17 · worker · `feat(workorder): persist workorders in postgres with rls` — schema,
  migraciones, RLS, índices; tests de integración, paridad y aislamiento.
- **T9.5** · S17 · worker · `docs(workorder): document model, ports and warranty/billing links` —
  README con modelo, transiciones, puertos, errores y contratos opacos con Warranty/Billing/Documents;
  verificación final de gates.

## Abiertos (cerrar antes de T9.1)

- Flujo de estados y si hay presupuesto/aprobación previa del cliente (o queda en Orders/Billing).
- Campos del snapshot de equipo (IMEI/serie, marca, modelo, accesorios, estado al recibir).
- Si la orden maneja estimaciones de tiempo (el catálogo ya modela `estimatedTimeMin`).
- Si el consumo de repuestos lo dispara la orden por outbox o el host al cerrarla.
- Si hay numeración propia de órdenes por empresa y su formato.
- Si el precio estimado vive en WorkOrder o es solo una referencia a Pricing/Billing.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T9.
