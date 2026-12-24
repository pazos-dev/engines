# Billing — readiness y evidencia de cierre de T5

Este documento consolida el checklist de aceptación de T5 (Billing), la evidencia observada de
gates y los límites declarados. No reemplaza al plan [`../odd/tasks/billing.md`](../odd/tasks/billing.md)
ni al tablero [`../../../odd/tasks/estado.md`](../../../odd/tasks/estado.md).

## Estado de tareas

| Task | Commit | Estado |
| --- | --- | --- |
| T5.1 scaffold y skill pragmatic-engineering | `5b5f5fd` | Hecha |
| T5.2 tenant, UoW, RLS, idempotencia, outbox, inbox, `0001_init` | `e34b635` | Hecha |
| T5.3 cálculo comercial exacto y configuración (`0002_configuration`) | `45a923d` | Hecha |
| T5.4 Quote/Sale, conversión idempotente, CQRS (`0003_quotes_sales`) | `6428451` | Hecha |
| T5.5 Purchase, desglose de costo (`0004_purchases`) | `488260e` | Hecha |
| T5.6 Invoice borradores, fuentes N:M, series (`0005_invoices_series`) | `3546761` | Hecha |
| T5.7 `issueInvoice` atómico idempotente, obligaciones y outbox (`0006_invoice_issuance_obligations`) | `f4a687c` | Hecha |
| T5.8 StockPort, Delivery, reserva/backorder, mostrador (`0007_fulfillment`) | `fbcb099` | Hecha |
| T5.9 GoodsReceipt, costo por recepción (`0008_goods_receipts`) | `83b41f9` | Hecha |
| T5.10 Return, CreditNote/DebitNote, límites (`0009_returns_notes`) | `b22e75c` | Hecha |
| T5.11 PostingJob, AccountingMapping, retry (`0010_posting_jobs`) | `acdd385` | Hecha |
| T5.12 FiscalPort, FiscalOperation, numeración externa (`0011_fiscal_operations`) | `edb5c71` | Hecha |
| T5.13 warrantyPolicy/unitIds, eventos de garantía (`0012_warranty_facts`) | `566338d` | Hecha |
| T5.14 suite e2e, RLS, migraciones, concurrencia | `4bd8560` | Hecha |
| T5.15 benchmarks reproducibles | `428ab53` | Hecha |
| T5.16 documentación pública, runbook y readiness | `7731195` | Hecha |

A11 se resolvió por slice en cada task; A12 quedó cerrado con el dueño (Log L48). No quedan
abiertos bloqueantes para T5.

## Cobertura de Specs

- **S1** (planificación de facturación de ventas/compras conectada con contabilidad y los demás
  motores): modelo comercial Billing, puertos y contrato contable implementados; integraciones
  reales de motores externos declaradas por contrato.
- **S5** (ventas y compras en un motor con reglas diferenciadas): `Sale` y `Purchase` separados
  dentro de `billing-core`, con comandos, reglas y migraciones propias.
- **S6** (reservar existencias antes de emitir y coordinar con outbox): `StockPort`, reserva al
  confirmar venta, liberación en rollback, `Delivery`/`confirmCounterSale`, outbox transaccional
  y coordinador durable en el host por contrato.
- **S8** (garantías otorgadas distintas de políticas): snapshot `warrantyPolicy` por línea,
  `unitIds`, eventos `billing.warranty-grant-requested` por entrega/recepción/devolución, sin
  duplicar por facturación parcial.
- **S9** (frontera con Tesorería y saldo derivado): `PaymentObligation`/`PaymentPlan` inmutables en
  Billing; liquidación y saldos en Treasury.
- **S10** (SaaS separado de facturación comercial): fuera de alcance de Billing, sin código de
  suscripciones ni entitlements en este motor.

## Invariantes y aceptación

- [x] Aislamiento por empresa en lectura/escritura, RLS `ENABLE`+`FORCE` con rol app sin
  `BYPASSRLS`, FKs compuestas y ámbito vacío denegado (suites RLS y `e2e-rls-cross-module`).
- [x] Factura emitida y condiciones acordadas inmutables; cambios explícitos y auditables;
  revisión optimista sin sobreescritura.
- [x] Totales, descuentos, impuestos, conversiones y cuotas exactos con `@pazos-dev/money`; rechazo
  de mezcla de monedas no convertida, overflow y cantidades inválidas.
- [x] Sin sobrefacturación, sobreentrega, sobrerrecepción, sobredevolución ni sobrecrédito bajo
  concurrencia (suites de concurrencia y bloqueos).
- [x] Reserva no mueve stock; movimiento sólo al confirmar cumplimiento; lotes FIFO/explícitos
  trazables; productos y servicios diferenciados.
- [x] Efecto lógico único ante replays, duplicados y resultados desconocidos; rollback local
  íntegro; outbox durable; recuperación explícita fuera de transacción.
- [x] Obligaciones y notas trazables, sin saldo editable duplicado; pagos/cobros fuera de Billing.
- [x] Un `PostingJob` por hecho contable sin duplicar asiento; garantías no duplicadas por
  facturación parcial; timeout fiscal tratado como pendiente y reconciliado por consulta.

## Evidencia de gates observada

Corridas desde la raíz del repositorio (`/home/zero/Projects/contability/engines`):

- **T5.14 (suite final)**: `pnpm check` exit 0 con `billing-core` 138/138 y `billing-postgres`
  128/128 (19 tests e2e sobre PostgreSQL real, cadena de migraciones 0001–0012 ida/vuelta, RLS y
  concurrencia); `pnpm lint` exit 0; `pnpm format:check` exit 0.
- **T5.15 (benchmarks)**: `pnpm --filter @pazos-dev/billing-bench run bench` (perfil full, 3
  repeticiones, 7 escenarios) exit 0, 0 errores funcionales; perfil quick exit 0; resultados reales
  en [`../bench/results/2026-12-23-03a59c9.md`](../bench/results/2026-12-23-03a59c9.md). La corrida
  usa clúster PostgreSQL efímero con `fsync=off`/`synchronous_commit=off`/`full_page_writes=off`
  y no presupuesta producción; no hay umbrales/SLO.
- **T5.15 gates**: `pnpm check` exit 0 (`billing-core` 138/138, `billing-postgres` 128/128;
  resto del monorepo verde en esa corrida); `pnpm lint` exit 0 (solo warnings `max-lines`
  preexistentes, ninguno nuevo de bench); `pnpm format:check` exit 0.
- **T5.16 (documentación)**: `pnpm lint` exit 0; `pnpm format:check` exit 0; `pnpm check` exit 0
  (`billing-core` 138/138, `billing-postgres` 128/128); verificación de links internos de
  documentación: 32 links comprobados, 0 rotos.
- **Revisión pos-cierre (2026-12-23)**: test inestable de recepciones corregido para aceptar los
  dos órdenes válidos (`34ef762`); identidad de posteo compuesta
  `<documentKind>:<documentId>` (`cdab706`, con formato/expectativas actualizados en la pila);
  benchmark de carga/estrés `pg-stress-mixed` agregado a T5.15 con resultado real en
  [`../bench/results/2026-12-23-86afbc1.md`](../bench/results/2026-12-23-86afbc1.md) (2
  repeticiones, 0 errores y 0 conflictos; mediana global 63.3 req/s, p50 31.7 ms, p95 1.44 s, p99
  3.42 s, con 4/8/16/32 workers y contención observada). Gates finales de la revisión: `pnpm lint`
  exit 0, `pnpm format:check` exit 0, `pnpm check` exit 0 (`billing-core` 139/139,
  `billing-postgres` 128/128). Nota de entorno: corridas previas del check abortaron por un clúster
  PostgreSQL de pruebas huérfano en `/tmp/inventory-pg` (limpiado, sin defecto de código).

## Benchmarks

Ver [`../bench/README.md`](../bench/README.md) para metodología, parámetros, escenarios y límites.
El paquete es privado, no agrega dependencias externas y queda fuera de `pnpm check` (no tiene
`test`/`build`/`typecheck`), dentro de `pnpm lint` y `pnpm format:check`. Los escenarios cubren
cálculo core, obligaciones/posting, series, consumo de fuentes, outbox, consultas e idempotencia;
no miden emisión de compras, eventos de garantía ni separación SaaS. El perfil `stress` agrega
`pg-stress-mixed` (carga mixta concurrente sostenida por duración, con rampa de workers
4/8/16/32 y chequeos de invariantes por etapa); su corrida real está en
[`../bench/results/2026-12-23-86afbc1.md`](../bench/results/2026-12-23-86afbc1.md) (2 repeticiones,
0 errores funcionales, contención de locks medida y límites no durables declarados).

## Integraciones verificadas solo por contrato

No se declara integración real de extremo a extremo con motores/adaptadores aún no disponibles:

- Inventory real (`StockPort`): el host implementa el puerto en la misma sesión/UoW; los tests usan
  un doble funcional fiel.
- Contabilidad: asientos y períodos reales pertenecen al host/Contabilidad.
- Treasury: cobros, pagos, imputaciones y saldos pertenecen a Treasury.
- Valuation: valoración y COGS pertenecen a Valuation; Billing emite `billing.cost-recorded`.
- Warranty: garantías otorgadas, reclamos y resoluciones pertenecen a Warranty; Billing emite
  `billing.warranty-grant-requested`.
- DGI/CFE: `FiscalPort` y worker se validan con fake funcional; adaptador real en T12/host.
- Host worker: el coordinador de outbox/inbox está probado por contrato de stores; el servicio de
  despacho físico queda pendiente de cableado en el host.

## Límites conocidos y deuda declarada

- `0001_init` crea `erp_outbox_coordinator` si no existe; el operador puede pre-provisionarlo o el
  rol que migra debe poder crear roles (`CREATEROLE`).
- La identidad de posteo es `factId = <documentKind>:<documentId>` y no colisiona entre facturas y
  notas con el mismo id. La operación fiscal todavía usa `operationId = documentId` y
  `fiscal_operations` asume ids de documento únicos por empresa; si se relaja esa convención, debe
  aplicar el mismo criterio de tipo de documento.
- `0012.down` restaura `warehouse_id NOT NULL`; el rollback es válido en dev/test sin entregas de
  servicios.
- `retryPosting` sobre un job ya `pending` lanza `InvalidPostingTransitionError` (contrato previo;
  el reconciliador consulta estado antes de reintentar).
- El envío físico del outbox hacia consumidores externos no está cableado como servicio de
  despliegue en Billing; el host debe implementar el loop de claim/entrega/ack descripto en
  [`operaciones.md`](operaciones.md).
- Los benchmarks no son durables (`fsync=off` en clúster descartable) y no fijan metas de
  producción.

## Handoff para la próxima etapa de Billing

Estado dejado listo: T5.1–T5.16 implementadas y documentadas, 18 decisiones DB11–DB28 aprobadas,
A1–A12 resueltas (A11 por slice), **PRs #80 y #82–#98 mergeadas en `main`** (`e9f3399`), incluida la
clase de invocación `Billing` (`new Billing(db, options)` / `db.billing(options)`, commit
`231b9b0`), issue #61 cerrado con `estado:hecho`, tablero y este documento al día. **Ninguna T
siguiente del ERP ni task post-T5 pendiente fuera de B1/B2/integraciones.** Sin cambios pendientes
sin commitear.

### 1. Revisión y merge de la pila (decisión humana)
1. Pila #82–#97 y #98 **ya mergeada** en `main` (`e9f3399`) junto con el plan #80; no quedan PRs
   abiertas de Billing. Para cambios nuevos, abrir rama/PR por task desde `main`. La revisión nativa
   RDD del candidato acumulado quedó bloqueada por `lens_context_budget_exceeded`; si se requiere,
   hacerla por PR/commit chico.
2. Revisión nativa RDD: el candidato acumulado T5.1–T5.16 fue rechazado en preflight con
   `lens_context_budget_exceeded` (sin autoridad de review creada; no hay nada que abandonar). Si
   se pide review nativa, hacerla por PR/rango chico (`--base-ref <rama anterior> --committed-only`)
   o con el alcance de un commit, dentro del presupuesto del proveedor.
3. Tras cada merge, las ramas hijas restantes deben re-apuntarse/mergearse en orden; CI raíz
   (`pnpm check`, `pnpm lint`, `pnpm format:check`) debe quedar verde. Si el check raíz falla por un
   clúster PostgreSQL temporal huérfano/corrupto de otro motor, diagnosticar y limpiar el residuo
   de pruebas antes de tocar código de Billing.

### 2. B1 candidato — identidad fiscal compuesta (si el dueño lo aprueba)
Pendiente de diseño/implementación (no iniciado): replicar en `fiscal_operations` el criterio ya
aplicado a posteo. Hoy `operation_id = document_id` y el unique es `(company_id, document_id)`; una
factura y una nota con el mismo id pueden colisionar. Propuesta concreta a acordar antes de escribir
código:
- `operationId = postingFactId(documentKind, documentId)` (formato `<documentKind>:<documentId>`,
  o helper equivalente para fiscal) y validación de identidad en `FiscalOperation`.
- Migración: nueva `0013_*` si T5.12 ya fue mergeada; si sigue en la pila, corregir `0011` antes del
  merge. Constraint `operation_id = document_kind || ':' || document_id`, unique
  `(company_id, document_kind, document_id)`, backfill de operaciones emitidas y claves de outbox
  `fiscal:<operationId>:requested` / payload `operationId` sin romper idempotencia.
- Adaptar `FiscalCommands`, `FiscalQueries`, worker (`processFiscalOperation`), `FiscalPort` y
  `FiscalOperation`/DTOs, más tests de emisión, concurrencia, replay, timeout→query, rechazo, RLS,
  migraciones y e2e. Actualizar `docs/schema.md`, `docs/operaciones.md` y `readiness.md`.
- Vectores de aceptación: factura y nota con mismo `documentId` generan operaciones fiscales
  distintas; replay/timeout/rechazo no duplican ni cambian ejes comercial/contable; constraint y
  backfill verificados; gates verdes y RED observado.

### 3. B2 candidato — endurecer carga/estrés (opcional, si se pide)
- Separar latencias y errores por operación (`order`/`query`/`outbox`/`idempotency`) en el reporte
  de `pg-stress-mixed` para aislar el p99 de ~4 s observado con 16–32 workers.
- Perfil `soak` más largo (minutos, no 5 s) para memoria/pool/fugas; inyección controlada de fallos
  y reconexión; mantener la regla de no inventar umbrales/SLO.
- Corrida contra PostgreSQL durable con `BILLING_BENCH_DATABASE_URL` (el clúster efímero usa
  `fsync=off`/`synchronous_commit=off`) y, si se quiere carga de servicio, host HTTP/proceso
  separado; Billing es librería embebible y hoy el bench mide el adaptador en un solo proceso.

### 4. Integraciones reales pendientes (en sus motores/tareas dueñas)
1. Inventory real: `StockPort` sobre su schema/sesión compartida (`fromSession`) y lotes/FIFO.
2. Host worker: servicio de despacho físico de outbox/inbox (claim/lease/ack/requeue) sobre
   `erp_outbox_coordinator`; Billing ya expone stores y contrato.
3. Contabilidad real: consumo de `billing.posting-requested`, períodos/mapeo y confirmación;
   `PostingJob`/`retryPosting`/reconciliación ya probados por contrato.
4. Treasury (cobros/pagos/saldos), Valuation (`billing.cost-recorded`), Warranty
   (`billing.warranty-grant-requested`) y DGI/CFE real (T12/host; `FiscalPort` fake funcional).
5. No declarar integración real de extremo a extremo hasta tener el adaptador/consumidor real de
   cada motor y sus pruebas de contrato.

### 5. Siguiente T del ERP (decisión humana)
El plan maestro (`odd/tasks/erp-modular.md`) deja para Fase 4/5: T7 Valuation, T8 Treasury,
T9 WorkOrder, T10 Warranty (T10.1–T10.4 dependen de T5) y T12 servicios del host, entre otras.
Antes de arrancar: elegir la T con el dueño, leer su plan/brief, cerrar abiertos con el dueño y
actualizar tablero/issue. No hay ninguna task marcada `en curso` al dejar este handoff.
