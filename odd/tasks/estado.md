# Estado del ERP modular — tablero de tareas

Tablero único para saber **qué está hecho y qué sigue** del plan `odd/tasks/erp-modular.md`. Cada
agente que trabaja en un motor o tarea de este plan lo actualiza acá; el plan de cada tarea vive en su
propia carpeta (columna «Plan»).

## Regla para agentes (obligatoria)

1. **Antes** de tocar código, leer el plan de la tarea hasta `## Log` y cerrar los `## Abiertos` que
   bloqueen la primera task. Si una task choca con una decisión del plan, se pregunta; no se re-decide
   en silencio.
2. **Al arrancar** una task, marcarla acá como `en curso` (`[~]`) con la fecha. Un agente no tiene más
   de una task `en curso` a la vez.
3. **Al cerrarla**, sólo con los gates verdes (`pnpm check`, `pnpm lint`, `pnpm format:check`) y la
   verificación observada, marcarla `hecho` (`[x]`) con la fecha y el commit (`sha corto`). Sin
   verificación no hay `hecho`: una task a medias queda `en curso` o `bloqueada`.
4. Si se bloquea o espera una decisión, marcarla `bloqueado` (`[!]`) con el motivo.
5. Al cerrar una task, agregar la evidencia al final de su línea y actualizar la sección
   «Próximo paso».
6. No se arranca una task cuyas dependencias estén pendientes (ver «Orden por fases»).
7. El tablero se actualiza en el mismo commit que la task o en el commit de cierre.
8. **Espejo en GitHub**: cada motor tiene su issue en `pazos-dev/engines` (link en su sección).
   El tablero manda; el issue se actualiza en el mismo paso: label `estado:pendiente` →
   `estado:en-curso` al arrancar, checkboxes `[x]` con fecha y commit al cerrar cada task, y
   `estado:hecho` + cierre del issue cuando todas las tasks del motor están hechas.

Formato de la línea: se conserva el texto y se le agrega al final, por ejemplo:
`— en curso 2026-12-17` · `— hecho 2026-12-17 · commit abc1234` · `— bloqueado: <motivo>`.

Leyenda: `[ ]` pendiente · `[~]` en curso · `[x]` hecho · `[!]` bloqueado.

## Próximo paso

- **T14** · WorkOrder, evolución del dominio — `engines/workorder/odd/tasks/workorder-evolution.md`: plan en PR, esperando aprobación del dueño (2027-01-01).
- **T9** · WorkOrder — `engines/workorder/odd/tasks/workorder.md` · Issue [#65](https://github.com/pazos-dev/engines/issues/65): en curso en `feat/workorder-engine`, T9 completa (T9.1–T9.20) y mergeada en `main` (`1317fad1`, CI verde); PRs apiladas desde #125.
- **T7** · Valuation — `engines/valuation/odd/tasks/valuation.md` · Issue [#63](https://github.com/pazos-dev/engines/issues/63) (Fase 4).
  **T7 completa y mergeada en `main`** (2026-12-31): T7.1–T7.6 hechas y documentadas; PRs #113 → #114 → #115 → #116 → #117 → #123 mergeadas en orden (merge commits `33c32f07`, `d625640e`, `82d66688`, `257c59e5`, `c36c7e13`, `441d7447`); revisión del dueño aplicada en `3f6fa00b` (dominio), `a737f536` (aplicación), `f21db177` (PostgreSQL) y `23911501` (docs). Evidencia en las líneas T7 y en `engines/valuation/odd/tasks/valuation.md` (Log L1–L11); gates de la cabeza mergeada: `pnpm check` raíz exit 0, valuation-core 97/97, valuation-postgres 54/54, lint 0 errores, format verde, CI verde (PR #116 relanzado tras flake de identity-node). Issue #63 cerrado con `estado:hecho`. Después siguen **T8 Treasury** (issue #64), **T9 WorkOrder** (issue #65) y, fuera de este monorepo, **T11/T12** (host, issues #67/#68).
- **T8** · Treasury — `engines/treasury/odd/tasks/treasury.md` · Issue [#64](https://github.com/pazos-dev/engines/issues/64) (Fase 4).
  **T8 completa** (2026-12-30) en PRs encadenadas #118–#122 (`feat/treasury-engine` → `feat/treasury-t8-2` → `t8-3` → `t8-4` → `t8-5`): T8.1 scaffold (`444b290`), T8.2 dominio `settlement` (`af4a0eb`), T8.3 comandos/queries/memory (`c846531`), T8.4 Postgres con RLS (`c6d3fe0`), T8.5 docs (`79b018e`) y correcciones del review nativo (`99676cb` tope acumulativo de obligación e idempotencia por operación; `0f90ab5` diagnóstico de conflicto y SQL con anulaciones de origen) de la verificación independiente (`70f7fd0` tope de obligación entre orígenes en memoria y precheck Postgres con anulaciones de origen) y de la revisión externa de las PRs (`18a35869` dirección/`obligationAmount`/cuentas/idempotencia durable/outbox_delivery/lecturas repetibles; `50c9bad8` constraint de dirección en base y comparación de metadatos en replay). Verificación final (`b2596b4..50c9bad8`): S9, DT1–DT6 y T8.1–T8.5 `met`. Gates: `treasury-core` 58/58, `treasury-postgres` 25/25 (PostgreSQL real), `pnpm lint` exit 0, `pnpm format:check` exit 0 y `pnpm check` raíz exit 0 (4m 03s) sobre la cabeza de la rama. Correcciones del review aplicadas en la rama `feat/treasury-t8-5` (schema/migraciones, `runRead`, tests y docs; el padre commitea después).
- **T5** · Billing — `engines/billing/odd/tasks/billing.md` · Issue [#61](https://github.com/pazos-dev/engines/issues/61) (Fase 3).
  **T5 completa y mergeada en `main`** (`e9f3399`, 2026-12-23): T5.1–T5.16 + revisión pos-cierre (`34ef762`, `cdab706`, `bc4a83b`, stress `pg-stress-mixed` en `engines/billing/bench/results/2026-12-23-86afbc1.md`) + clase de invocación única `Billing` (`231b9b0`); PRs #80 y #82–#98 mergeadas (sin PRs abiertas de Billing). Evidencia: `engines/billing/docs/readiness.md`; handoff de pendientes B1 fiscal/B2 stress/integraciones reales en el mismo documento. Gates de la cabeza mergeada: `pnpm lint`/`format:check`/`check` exit 0 (`billing-core` 139/139, `billing-postgres` 129/129, CI PR #98 verde).
- **T10** · Warranty — `engines/warranty/odd/tasks/warranty.md` · Issue [#66](https://github.com/pazos-dev/engines/issues/66) (Fases 3 y 5).
  **T10 completa y mergeada en `main`**: T10.1–T10.16 cerradas; T10.16 en PR #111 (`5d2ac7b`) y tuning post-merge en PR #112 (`b2596b4`). Evidencia: `engines/warranty/docs/readiness.md`. Gates: core 216/216, postgres 122/122, `pnpm check`/`lint`/`format:check` raíz exit 0.

## Orden por fases

- **Fase 1 · Fundamentos**: T1 Money kernel · T2 Arquitectura transversal (docs) · T13 Contabilidad
  adopta el kernel (después de T1).
- **Fase 2 · Maestros comerciales**: T3 Party · T4 Pricing (depende de T1 y T2).
- **Fase 3 · Facturación e integración**: T6 Inventory (puede arrancar en paralelo a T3/T4) · T5
  Billing (depende de T1, T2, T3, T4 y T6) · T10.1–T10.9 Warranty (políticas y garantías otorgadas/recibidas) ·
  T12 servicios del host según servicio.
- **Fase 4 · Tesorería y valuación**: T7 Valuation (depende de T1, T5 y T6) · T8 Treasury (depende de
  T1 y T5).
- **Fase 5 · Órdenes de trabajo y reclamos**: T9 WorkOrder (depende de T2, T3 opcional y T6) ·
  T10.10–T10.16 Warranty (reclamos, resoluciones y cierre; depende de T9).
- **Fase 6 · Comercialización SaaS**: T11 Plataforma SaaS (host; depende de T2 y del contrato de
  Identity).

---

## T1 · Money kernel — `packages/money` (`@pazos-dev/money`)

Plan: `packages/money/odd/tasks/money-kernel.md` · Issue: [#57](https://github.com/pazos-dev/engines/issues/57) · Fase 1 · Spec S11 · depende de: nada · Abiertos:
ninguno.

- [x] **T1.1** · `feat(money): scaffold shared money kernel package` — `packages/money` (package.json, tsconfigs, script de tests, `RoundingMode`, barril, README esqueleto), `packages/*` en `pnpm-workspace.yaml`, `tests/public-api.test.mjs`. — hecho 2026-12-17 · commit 18e0986
- [x] **T1.2** · `feat(money): add currency and iso 4217 catalog` — `Currency`, `MoneyError` y `currency-catalog.ts` extraídos, script `sync:iso4217` reubicado, DTO `CurrencyJSON`, tests IC01–IC12 y validaciones de `Currency`. — hecho 2026-12-17 · commit b44f011
- [x] **T1.3** · `feat(money): add exact decimal arithmetic` — `MoneyError` (con `INVALID_DECIMAL`), `Decimal` completo y helper de redondeo compartido; tests de aritmética, redondeo, división, negativos, `bigint` grande y rechazos. — hecho 2026-12-17 · commit e028063
- [x] **T1.4** · `feat(money): add exact money, rounding and exchange rate` — `Money` con `multiply(Decimal, modo?)`, `ExchangeRate` con `factor: Decimal`, DTO `MoneyJSON`, barril final (sin `MoneyFactor` en el kernel); tests M01–M15, RD01–RD20, regresiones y ExchangeRate. — hecho 2026-12-17 · commit b82a0fc
- [x] **T1.5** · `docs(money): document kernel api and extracted rules` — README con API, invariantes, procedencia de la extracción, script del catálogo y verificación final de gates. — hecho 2026-12-17 · commit 5d86d6a
- Revisión PR #56 (2026-12-17): constructores de valor protegidos en runtime (`883d0ab`), tope de 10 000 partes o pesos en `Money.allocate` (`3e357c4`), regeneración ISO 4217 reproducible offline (`06f93b1`) y documentación de `ExchangeRate`/`Money.multiply` corregida sin ampliar contrato. PR #56 mergeada a `main` con merge commit `b8534fd` (2026-12-17).
- Conversión `ExchangeRate.convert(amount, mode?)` aprobada por el dueño e implementada en la rama `feat/money-convert` (ver plan `L12`); PR #70 mergeado a `main` con merge commit `a0178d6` (2026-12-18).

## T2 · Arquitectura transversal — `docs/**`

Plan: `docs/odd/tasks/arquitectura-transversal.md` · Issue: [#58](https://github.com/pazos-dev/engines/issues/58) · Fase 1 · Specs S12, S15 · depende de: nada ·
Abiertos: ninguno.

- [x] **T2.1** · `docs(architecture): define tenant context and row level security` — `docs/multiempresa.md` con el contrato completo y los tests obligatorios. — hecho 2026-12-17 · commit 25fe370
- [x] **T2.2** · `docs(architecture): define durable outbox, inbox and idempotency` — `docs/outbox-inbox.md` y `docs/idempotencia.md` enlazados. — hecho 2026-12-17 · commit 7f77858
- [x] **T2.3** · `docs(architecture): define versioned postgres migrations` — `docs/migraciones.md` con formato de archivos, runner y regla de no `DROP SCHEMA`. — hecho 2026-12-17 · commit 3681195
- [x] **T2.4** · `docs(architecture): define saas contracts and provisioning` — `docs/saas-contracts.md` con entidades, contrato de consumo, cupos y provisioning; sin implementación. — hecho 2026-12-17 · commit da86d4f
- Primera revisión (2026-12-18): correcciones de arquitectura plegadas en `docs/odd/tasks/arquitectura-transversal.md` (`8da49e0`) y los cinco documentos escritos en la rama `docs/arquitectura-transversal`.
- Segunda revisión de la PR #72 (2026-12-18): ajustes P1–P6 aplicados en `5d0d121` (`app.company_id`, `operation_id` vs `claim_id` y reconciliación, cupo atómico con el efecto, enrutamiento del host, inbox con `producer`, `attempts` por lease vencido, provisioning con lease, recuperación no transaccional); PR abierta hasta aprobación del dueño.

## T3 · Party — `engines/party`

Plan: `engines/party/odd/tasks/party.md` · Issue: [#59](https://github.com/pazos-dev/engines/issues/59) · Fase 2 · Specs S2, S3 · depende de: T2 (no usa Money) ·
Abiertos: 4 (ver el plan).

- [x] **T3.1** · `feat(party): scaffold party engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles, `tests/public-api.test.mjs`. — hecho 2026-12-18 · commit 5edcce7
- [x] **T3.2** · `feat(party): add party aggregate and fiscal snapshot` — `PartyId`, `Party`, roles, identificación fiscal, estado activo, `PartySnapshot`, errores y tests de validación e inmutabilidad. — hecho 2026-12-18 · commit 0ca0691
- [x] **T3.3** · `feat(party): add party commands, queries and memory adapter` — puerto `PartyRepository`, adaptador en memoria, `PartyCommands`, `PartyQueries` con cursor y snapshots en lote; tests de contrato y comandos. — hecho 2026-12-18 · commit cd2f21c
- [x] **T3.4** · `feat(party): persist parties in postgres with rls` — schema `party`, migraciones up/down, RLS forzado, índices de búsqueda y unicidad; tests de integración, paridad y aislamiento. — hecho 2026-12-18 · commit db22043
- [x] **T3.5** · `docs(party): document model, ports and snapshot contract` — README con modelo, puertos, esquema, errores y contrato de snapshot con Billing; verificación final de gates. — hecho 2026-12-18 · commit 1c3347e

## T4 · Pricing — `engines/pricing`

Plan: `engines/pricing/odd/tasks/pricing.md` · Issue: [#60](https://github.com/pazos-dev/engines/issues/60) · Fase 2 · Spec S4 · depende de: T1 y T2 · Abiertos: ninguno.

- [x] **T4.1** · `feat(pricing): scaffold pricing engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles, `tests/public-api.test.mjs`. — hecho 2026-12-19 · commit 818acd9
- [x] **T4.2** · `feat(pricing): add price list, entry and offer domain` — `SellableId` opaco, `PriceList`, `PriceEntry`, `Offer`, vigencia `[from, to)` sobre instantes UTC, reglas de no solape, validaciones (importe negativo/cero, `validTo > validFrom`, `supersedesId` coherente, lista inactiva), cierre controlado de `validTo`, errores nombrados y tests de límites/inmutabilidad. — hecho 2026-12-19 · commit f5808e3
- [x] **T4.3** · `feat(pricing): add commands, queries and memory adapter` — comandos de lista/precio/oferta incluido `changePrice` atómico; `resolve`, `resolveMany`, `resolveOffer` y `resolveOffers` por instante con `defaultCurrency` por empresa; clave de idempotencia en `addPrice`/`changePrice`/`addOffer`; adaptador en memoria; tests de contrato. — hecho 2026-12-19 · commit 5ab9e85
- [x] **T4.4** · `feat(pricing): persist prices in postgres with exclusion constraint` — schema, migraciones (`btree_gist`, `tstzrange`, exclusiones de entradas y ofertas, FKs compuestas, `pricing.idempotency_keys`), RLS, transacción de `changePrice`, tests de concurrencia y paridad. — hecho 2026-12-19 · commit 9dbe95c
- [x] **T4.5** · `docs(pricing): document pricing model and retire old draft` — README con modelo, puertos, errores y esquema; puntero en `odd/tasks/precios.md` al plan nuevo; verificación final de gates. — hecho 2026-12-19 · commit 7bee5e4

## T5 · Billing — `engines/billing`

Plan: `engines/billing/odd/tasks/billing.md` · Issue: [#61](https://github.com/pazos-dev/engines/issues/61) · Fase 3 · Specs S1, S5, S6, S8, S9, S10 · depende de: T1, T2, T3, T4 y T6. 18 decisiones DB11–DB28 aprobadas; plan consolidado revisado (PR #80). Abiertos A1–A12 por tarea, uso obligatorio de pragmatic-engineering. T5.1–T5.14 hechas 2026-12-20 (`5b5f5fd`, `e34b635`, `45a923d`, `6428451`, `488260e`, `3546761`, `f4a687c`, `fbcb099`, `83b41f9`, `b22e75c`, `acdd385`, `edb5c71`, `566338d`, `4bd8560`); T5.15 hecha 2026-12-23 (`428ab53`); T5.16 hecha 2026-12-23 (`7731195`). **T5 completa.**

- [x] **T5.1** · `feat(billing): scaffold packages and pragmatic engineering` · depende de: — · Paquetes core/postgres, AGENTS.md, skill pragmatic-engineering adaptada a Billing, README, exports, compilación y API pública mínima. Verificar AGENTS, estándar, workspace y test de importación. — hecho 2026-12-20 · commit 5b5f5fd
- [x] **T5.2** · `feat(billing): establish tenant transactions and durable commands` · depende de: T5.1 · Puertos de UoW, ámbito empresa/actor, adaptador y migraciones base, RLS, idempotencia y Outbox/Inbox conforme a contratos transversales. Tests reales de rollback, replay, claves en conflicto y pool multitenant. — hecho 2026-12-20 · commit e34b635
- [x] **T5.3** · `feat(billing): implement exact commercial calculations` · depende de: T5.2 · Líneas tipadas, Money/Decimal, precios/snapshots, descuentos por línea/globales, impuestos inclusivos/exclusivos, monedas y redondeo; configuración de tasas y políticas con su adaptador. Vectores, propiedades y reparto exacto. — hecho 2026-12-20 · commit 45a923d
- [x] **T5.4** · `feat(billing): implement quotes and independent sales` · depende de: T5.3 · Quote y Sale con líneas propias, conversiones y venta directa, estados y confirmación, edición optimista, permisos de precio, persistencia y CQRS. Tests de snapshots, vencimiento y no duplicar conversión. — hecho 2026-12-20 · commit 6428451
- [x] **T5.5** · `feat(billing): implement independent purchases` · depende de: T5.3, T5.4 · Purchase y PurchaseLine, pedido integrado, precios negociados, desglose de costos, confirmación y consultas; sin entradas físicas automáticas. Tests de compras y estados independientes. — hecho 2026-12-20 · commit 488260e
- [x] **T5.6** · `feat(billing): implement invoice sources and series` · depende de: T5.4, T5.5 · Invoice y líneas de origen N:M, facturación parcial/consolidada, límites y locks, series locales/externas, unicidad de comprobante de proveedor. Borradores; emisión pública se habilita con obligaciones en T5.7. Tests de numeración concurrente y allocations. — hecho 2026-12-20 · commit 3546761
- [x] **T5.7** · `feat(billing): issue invoices and payment obligations` · depende de: T5.6 · Emisión/registro inmutable con obligaciones por cobrar/pagar, cuotas, fechas y outbox; interoperabilidad con Treasury por ids opacos. Tests de atomicidad, importes exactos y replay; política de reserva de bienes se integra en T5.8 antes de habilitar venta de mercancía en el host. — hecho 2026-12-20 · commit f4a687c
- [x] **T5.8** · `feat(billing): integrate reservations and deliveries` · depende de: T5.4, T5.7 · StockPort, reservas por demanda, Delivery y entregas parciales, almacén/lote o FIFO, consumo y liberación, venta de mostrador coordinada, protección de repuestos ya consumidos. Tests con contratos reales de Inventory, rollback y concurrencia. — hecho 2026-12-20 · commit fbcb099
- [x] **T5.9** · `feat(billing): implement goods receipts and cost dispatch` · depende de: T5.5, T5.7, T5.8 · GoodsReceipt y recepciones parciales con entrada efectiva, trazabilidad a compras/facturas/lotes; captura y asignación de componentes de costo y hechos para Valuation, sin duplicar valoraciones. Tests de sobrerrecepción, reintentos y reconciliación. — hecho 2026-12-20 · commit 83b41f9
- [x] **T5.10** · `feat(billing): implement returns and economic corrections` · depende de: T5.7, T5.8, T5.9 · Return y notas de crédito/débito de venta y compra, vínculos por línea, cantidades/importe acumulados, correcciones de obligaciones y hechos compensatorios. Tests de parcialidad, concurrencia y no producir stock por una nota. — hecho 2026-12-20 · commit b22e75c
- [x] **T5.11** · `feat(billing): integrate durable accounting dispatch` · depende de: T5.7, T5.9, T5.10 · Mapeo por empresa, PostingJob, hechos, errores, reintentos y referencias a asientos; contrato con host/Contabilidad y coordinación con Valuation/Treasury. Tests de balance bajo política definida y reconciliación de respuesta perdida. — hecho 2026-12-20 · commit acdd385
- [x] **T5.12** · `feat(billing): integrate fiscal authorization and reconciliation` · depende de: T5.6, T5.7, T5.10 · FiscalPort, series externas, estados independientes, evidencia y outbox; fakes funcionales y pruebas de timeout/consulta/replay/rechazo, sin DGI real dentro de Billing. — hecho 2026-12-20 · commit edb5c71
- [x] **T5.13** · `feat(billing): integrate warranty grant requests` · depende de: T5.8, T5.9, T5.10 · Snapshots y hechos de entrega, recepción, servicio y devolución por cobertura; contrato durable con Warranty, sin duplicar garantías por factura parcial. Tests con fakes funcionales y contratos. — hecho 2026-12-20 · commit 566338d
- [x] **T5.14** · `test(billing): verify end-to-end contracts and concurrency` · depende de: T5.1–T5.13 · Flujos completos de mostrador, entrega diferida, compras, crédito, servicios y fallos; suites PostgreSQL/RLS, migraciones, concurrencia y seguridad. Integraciones aún no disponibles se verifican por contrato y quedan declaradas. — hecho 2026-12-20 · commit 4bd8560
- [x] **T5.15** · `perf(billing): add reproducible engine benchmarks` · depende de: T5.14 · Benchmarks core/adapter, latencias, throughput y contención con perfiles y semillas reproducibles; informar entorno, carga y errores sin umbrales inventados. — hecho 2026-12-23 · commit 428ab53
- [x] **T5.16** · `docs(billing): document public contracts and release readiness` · depende de: T5.14, T5.15 · README, ejemplos, contratos, schema, operaciones y errores, runbook de outbox y reconciliación; evidencia de gates, aceptación y checklist final. No declarar integración externa real si solo se probó contrato. — hecho 2026-12-23 · commit 7731195

## T6 · Inventory — integración con facturación y endurecimiento

Plan: `engines/inventory/odd/tasks/integracion-facturacion.md` · Issue: [#62](https://github.com/pazos-dev/engines/issues/62) · Fase 3 (puede arrancar en paralelo a
T3/T4) · Spec S6 · depende de: T2 · Abiertos: ninguno.

- [~] **T6.1** · `fix(inventory): force row level security and version schema` — RLS `FORCE` con `USING` y `WITH CHECK`, rol de app sin `BYPASSRLS`, migraciones `up`/`down` del schema, tests de aislamiento y de schema desde cero. — hecho 2026-12-20 · commit b2adce7
- [x] **T6.2** · `feat(inventory): tie reservations to demand references` — reserva por `reference` opaca, confirmación/consumo/liberación idempotentes, errores nombrados y barrido de vencidas respetando referencias confirmadas; tests de concurrencia de la última unidad y consumo repetido. — hecho 2026-12-20 · commit 44c5336
- [x] **T6.3** · `feat(inventory): verify shared transaction with billing flow` — prueba de integración del patrón de transacción compartida (reserva + emisión en la misma unidad de trabajo, rollback libera, reintento no duplica) y ajustes mínimos del adaptador si hacen falta. — hecho 2026-12-20 · commit 098e23e
- [x] **T6.4** · `docs(inventory): document reservation contract for billing` — README con contrato de reservas/consumo por referencia, semántica del barrido, errores y requisitos de migración/RLS; verificación final de gates y suite existente verde. — hecho 2026-12-20 · commit 151987f
- T6 completa (2026-12-20): T6.1 `b2adce7` · T6.2 `44c5336` (revisión nativa aprobada `review-077bd09f0f2c6e3c`) · T6.3 `098e23e` · T6.4 `151987f`; assess de T6.3 (medium) y T6.4 (passive) no due.
- Revisión PR #78 (2026-12-20): 3 hallazgos + cuidado de rollback corregidos en `d6b91e2` (backfill de `expired` en 003, `reservationId` explícito con migración 004, `consume` no positivo, down de 003 guardado); revisión nativa `review-7112087bea20e97c` aprobada y ack quemado; advisories informativos R2-001, R3-001, R3-002, R4-001.

## T7 · Valuation — `engines/valuation`

Plan: `engines/valuation/odd/tasks/valuation.md` · Issue: [#63](https://github.com/pazos-dev/engines/issues/63) · Fase 4 · Spec S7 · depende de: T1, T5 y T6 ·
Decisiones DV1–DV5 aprobadas (2026-12-30); todos los abiertos cerrados.

- [x] **T7.1** · `feat(valuation): scaffold valuation engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública. — hecho 2026-12-30 · commit ee4dafd · gates: valuation-core 1/1, valuation-postgres 1/1, pnpm check/lint/format:check raíz exit 0 · PR #113
- [x] **T7.2** · `feat(valuation): add average and fifo costing domain` — configuración de método, capas FIFO, promedio ponderado, cálculo de costo de venta, ajustes append-only y errores; tests con el ejemplo 10×100 + 10×150 = 20 a 125 y costo de venta/margen. — hecho 2026-12-30 · commit eb589e9 · gates: valuation-core 25/25, pnpm check/lint/format:check raíz exit 0 · PR apilada sobre feat/valuation-engine
- [x] **T7.3** · `feat(valuation): add costing commands, queries and memory adapter` — registro idempotente de ingresos/salidas desde referencias opacas, ajustes, consultas de costo unitario/valor/costo de ventas; tests de contrato. — hecho 2026-12-30 · commit 67b39276 · gates: valuation-core 55/55, pnpm check/lint/format:check raíz exit 0 · revisión nativa aprobada (review-6d9509587cc9a00a)
- [x] **T7.4** · `feat(valuation): persist valuation in postgres with rls` — schema, migraciones, RLS, idempotencia y tests de concurrencia/paridad/aislamiento. — hecho 2026-12-30 · commit d9aab5b9 · gates: valuation-core 55/55, valuation-postgres 19/19, pnpm check/lint/format:check raíz exit 0
- [x] **T7.5** · `docs(valuation): document methods, events and contracts` — README con modelo, puertos, errores y contrato con Billing/Inventory/host; verificación final de gates. — hecho 2026-12-30 · commit e45c0cae · gates: valuation-core 55/55, valuation-postgres 19/19, pnpm check/lint/format:check raíz exit 0 · PR #117
- [x] **T7.6** · `feat(valuation): add outflow, transfer and return cost operations` — contrato de integración de salidas: pérdidas, consumo de servicio, devolución a proveedor, transferencia entre depósitos y devolución de cliente; comandos propios, outbox v1 por propósito, consultas y Postgres con RLS. — hecho 2026-12-30 · commits 66c29750 + e526c382 + docs 7491650a · gates: valuation-core 97/97, valuation-postgres 54/54, pnpm check/lint/format:check raíz exit 0 · PR #123

## T8 · Treasury — `engines/treasury`

Plan: `engines/treasury/odd/tasks/treasury.md` · Issue: [#64](https://github.com/pazos-dev/engines/issues/64) · Fase 4 · Spec S9 · depende de: T1 y T5 ·
Decisiones DT1–DT6 aprobadas (2026-12-30); todos los abiertos cerrados; T8 completa.

- [x] **T8.1** · `feat(treasury): scaffold treasury engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública. — hecho 2026-12-30 · commit 444b290
- [x] **T8.2** · `feat(treasury): add accounts, payments and allocation domain` — cajas, cuentas bancarias, cobros, pagos, anticipos, imputaciones; invariantes de saldo, anulaciones y errores; tests. — hecho 2026-12-30 · commit af4a0eb
- [x] **T8.3** · `feat(treasury): add commands, queries and memory adapter` — comandos de cobro/pago/imputación/anulación/conciliación, consultas de saldo derivado y movimientos; tests de contrato e idempotencia. — hecho 2026-12-30 · commit c846531
- [x] **T8.4** · `feat(treasury): persist treasury in postgres with rls` — schema, migraciones, RLS, constraints de sobre-imputación, tests de concurrencia/paridad/aislamiento. — hecho 2026-12-30 · commit c6d3fe0
- [x] **T8.5** · `docs(treasury): document boundary with billing and derived balance` — README con modelo, puertos, errores y contrato con Billing/host; verificación final de gates. — hecho 2026-12-30 · commit 79b018e

## T9 · WorkOrder — `engines/workorder`

Plan: `engines/workorder/odd/tasks/workorder.md` · Issue: [#65](https://github.com/pazos-dev/engines/issues/65) · Fase 5 · Specs S17–S33 · depende de: T2, T3 (opcional) y
T6 · Abiertos: ninguno. Plan acordado y aprobado; reglas R1–R8 en el plan.

- [x] **T9.1** · `feat(workorder): scaffold workorder engine packages` — hecho 2026-12-31 · commit e21520a5 · gates: pnpm check/lint/format:check raíz exit 0
- [x] **T9.2** · `feat(workorder): add orders, intakes, items and lines` — hecho 2026-12-31 · commits 247cfc46 + 7257a1df + 6520850f + 4cb9431a · revisión nativa aprobada (review-2062f62bc8bd74f7) · gates: workorder-core 79/79, check en serie/lint/format:check raíz exit 0
- [x] **T9.3** · `feat(workorder): add diagnosis and versioned notes` — hecho 2026-12-31 · commits dc190a57 + 50da54d9 · revisión nativa aprobada (review-3a35db37bf54390a) · gates: workorder-core 97/97, check en serie/lint/format:check raíz exit 0
- [x] **T9.4** · `feat(workorder): add scope authorizations` — hecho 2026-12-31 · commits 48ae8297 + 8a8c8048 + 871ce339 · revisión nativa aprobada (review-06dbb83854273181) · gates: workorder-core 117/117, check en serie/lint/format:check raíz exit 0
- [x] **T9.5** · `feat(workorder): add executions, materials and outbox events` — hecho 2026-12-31 · commits 54d68e3f + f49b99f4 · revisión nativa aprobada (review-bab7cf0bdbda74dd) · gates: workorder-core 142/142, check en serie/lint/format:check raíz exit 0
- [x] **T9.6** · `feat(workorder): add outputs, closing, handover and reopening` — hecho 2026-12-31 · commits 315e5fd6 + ce897c4a + 331be8f1 · revisión nativa aprobada (review-2291bc28f68eac82) · gates: workorder-core 179/179, check en serie/lint/format:check raíz exit 0
- [x] **T9.7** · `feat(workorder): persist orders and history in postgres` — hecho 2026-12-31 · commits d4e72508 + 3739d334 · revisión Codex (sin revisión nativa: managed_assets_outdated) · gates: build/typecheck/test en serie, lint y format raíz exit 0
- [x] **T9.8** · `feat(workorder): persist authorizations, executions and outputs` — hecho 2026-12-31 · commits 16756804 + ea9e2b9b · revisión Codex (sin revisión nativa: managed_assets_outdated) · gates: build/typecheck/test en serie, lint y format raíz exit 0
- [x] **T9.9** · `feat(workorder): add encrypted device access secrets` (memoria y PostgreSQL) — hecho 2026-12-31 · commit 93489896 + arreglo · revisión Codex (sin revisión nativa) · gates: workorder 206 y 40, lint y format exit 0
- [x] **T9.10** · `feat(workorder): add work templates` (memoria y PostgreSQL) — hecho 2026-12-31 · commit e67133f2 + arreglo · revisión Codex (sin revisión nativa) · gates: serie con un solo fallo intermitente de pricing-postgres que pasa aislado; lint y format exit 0
- [x] **T9.11** · `feat(workorder): add time tracking` (memoria y PostgreSQL) — hecho 2026-12-31 · commit 433bc74e · revisión Codex sin hallazgos (sin revisión nativa) · gates: workorder 232 y 56, lint y format exit 0; suite raíz con 1 fallo ajeno (identity-postgres, vencimiento fijo 2027-01-01)
- [x] **T9.12** · `feat(workorder): add appointments without technician overlap` (ídem) — hecho 2026-12-31 · commit f483e419 + arreglo · revisión Codex (sin revisión nativa) · gates: workorder 244 y 63, lint y format exit 0; suite raíz solo con el fallo de identity que arregla la PR #138
- [x] **T9.13** · `feat(workorder): add preventive maintenance plans` (ídem) — hecho 2026-12-31 · commit 5cce0260 + arreglo · revisión Codex (sin revisión nativa) · gates: build/typecheck raíz, workorder 261 y 69, lint y format exit 0
- [x] **T9.14** · `docs(workorder): document model, contracts and readiness` — hecho 2026-12-31 · commit 511a3104 + arreglo · revisión Codex · gates: workorder 261 y 69, lint y format exit 0
- T9 completa en PRs apiladas #125–#137, #139, #140 y la de T9.14 (sin mergear); evidencia en `engines/workorder/docs/readiness.md`.
- [x] **T9.15** · `fix(workorder): close transaction contexts and order timer audit entries` — hecho 2027-01-01 · PR #144 · revisión Codex · tras la revisión externa
- [x] **T9.16** · `feat(workorder): consume an output as an item only once` — hecho 2027-01-01 · PR #145 · revisión Codex · tras la revisión externa
- [x] **T9.17** · `feat(workorder): require re-entry before working on delivered things` — hecho 2027-01-01 · PR #146 · revisión Codex · tras la revisión externa
- [x] **T9.18** · `feat(workorder): link returns to consumption and executions to scope` — hecho 2027-01-01 · PR #147 · revisión Codex · tras la revisión externa
- [x] **T9.19** · `test(workorder): measure order writes with large orders` — hecho 2027-01-01 · PR PR de T9.19 · revisión Codex · tras la revisión externa
- [x] **T9.20** · `fix(workorder): keep each physical unit in one place` — hecho 2027-01-01 · segunda revisión externa · revisión Codex · gates raíz exit 0

## T10 · Warranty — `engines/warranty`

Plan: `engines/warranty/odd/tasks/warranty.md` · Issue: [#66](https://github.com/pazos-dev/engines/issues/66) · Fase 3 (T10.1–T10.9), Fase 5 (T10.10–T10.16) · Spec S8 · depende de: T2, T3 y T5; T9 para reclamos/integración.
**DW1–DW12 aprobadas (2026-12-24)**. Seis abiertos originales cerrados; uso obligatorio de pragmatic-engineering. Plan consolidado, sin implementación ni gates de código observados. Próxima task T10.1 después de revisar el plan.

- [x] **T10.1** · `feat(warranty): scaffold warranty packages` · depende de: T2, T3, T5 · Scaffold core/postgres, AGENTS, README, workspace, skill local, export surface, tests según estándar del repo; sin dominio adelantado. — hecho 2026-12-24 · commit 7759683 · gates: pnpm check/lint/format:check exit 0 (core 1/1, postgres 1/1)
- [x] **T10.2** · `feat(warranty): add warranty foundations` · depende de: T10.1 · IDs/errores, Quantity exacta, term, calendario UTC, referencias físicas, direction, CompanyScope y puertos. — hecho 2026-12-24 · commit 7a6017f · gates: pnpm check/lint/format:check exit 0 (core 19/19, postgres 1/1)
- [x] **T10.3** · `feat(warranty): add reusable policies and assignments` · depende de: T10.2 · Políticas versionadas, asignaciones por sellable y tercero, snapshot; comandos/query y fake funcional. — hecho 2026-12-24 · commit 41deda8 · gates: pnpm check/lint/format:check exit 0 (core 36/36, postgres 1/1)
- [x] **T10.4** · `feat(warranty): persist policies with tenant isolation` · depende de: T10.3 · Migraciones up/down, schema, RLS, UoW, stores y consultas de políticas; paridad. — hecho 2026-12-24 · commit 88a4065 · fix de revisión 0e1569c · revisión nativa aprobada (review-84ff8c41aee5193d) · fix revisión PR #99 0897bac · gates: pnpm check/lint/format:check exit 0 (core 39/39, postgres 19/19)
- [x] **T10.5** · `feat(warranty): register issued and received grants` · depende de: T10.4 · Grant por cantidad/unidad, alta manual/custom/import, snapshot, source fact, evidencia; persistencia. — hecho 2026-12-24 · commit e96052f (core f9c05a1+78d81ef, postgres 7f73bca, fixes a4c3605+e96052f) · fix revisión Postgres a07cf6b · forward migration 0003 ec76702 · fixes revisión PR #100 96470ed · gates: core 55/55, postgres 26/26, pnpm check/lint/format:check exit 0
- [x] **T10.6** · `feat(warranty): activate and query warranty coverage` · depende de: T10.5 · Activación diferida, vigencia derivada, correcciones auditadas, anulación, búsquedas, estado y cantidades. — hecho 2026-12-25 · commit 57c851a (core 3ad65a8) · fix revisión nativa 61e8e8e · follow-up c4ef47b · fixes revisión PR #101 742c1f3 · gates: core 63/63, postgres 31/31, pnpm check/lint/format:check exit 0
- [x] **T10.7** · `feat(warranty): consume billing warranty facts` · depende de: T10.6 · Decoder v1, mapping del host de hechos, inbox e idempotencia, snapshots completos, contratos de invoice/activation. — hecho 2026-12-25 · commit 9201cb3 (core 851b374) · fixes revisión PR #102 caf6e3f · follow-up invoice slices 2243a17 · gates: core 79/79, postgres 36/36, pnpm check/lint/format:check exit 0
- [x] **T10.8** · `feat(warranty): publish warranty grant events` · depende de: T10.7 · Outbox y eventos de grants versionados, interoperabilidad con protocolo transversal. — hecho 2026-12-25 · commits c46f357 (core) + 07a3922 (postgres) · fixes revisión PR #103 44901c9+2e85a2b · PR #103 · revisión nativa core/PG aprobada · gates: core 94/94, postgres 48/48, pnpm check/lint/format:check exit 0
- [x] **T10.9** · `feat(warranty): verify grant readiness` · depende de: T10.8 · E2E políticas/garantías, documentación parcial, gates y baseline de benchmark. — hecho 2026-12-25 · commits 4a40cd3 (E2E) + 1cb9636 (bench) + 038437f (docs) · fixes revisión PR #104 86adfb5 + 73b9392 + 6250919 · PR #104 · revisión nativa aprobada · gates: core 96/96, postgres 57/57, pnpm check raíz exit 0 (intento 3)/lint/format:check exit 0
- [x] **T10.10** · `feat(warranty): add warranty claims lifecycle` · depende de: T10.9, T9 · Claim, máquina de estados, evidencias, historial transaccional; comandos/queries, PG. — hecho 2026-12-25 · commits 07a0aeb (core) + 4563485 (postgres) · fixes revisión nativa 67e01f7 + bfbd104 · fixes PR #105 b6c2653 · PR #105 · gates: core 112/112, postgres 62/62, pnpm check raíz exit 0 (intento 2)/lint/format:check exit 0
- [x] **T10.11** · `feat(warranty): add claim resolutions and coverage reservations` · depende de: T10.10 · Resolución vigente, líneas, revisiones, aprobación/rechazo, reservas por cantidad; PG. — hecho 2026-12-25 · commits 091fd9c + 5d43375 + fixes revisión b5b07f9 + 052650c · PR #106 · gates: core 136/136, postgres 73/73, pnpm check raíz exit 0 (intento 1)/lint/format:check exit 0
- [x] **T10.12** · `feat(warranty): confirm partial warranty executions` · depende de: T10.11 · Ejecuciones hijas, referencias, refund/repair/reject/other, efectos preservar/terminar, confirmación parcial. — hecho 2026-12-25 · commits 602513f + 0e96ead + fixes revisión 6793be0 · PR #107 · gates: core 165/165, postgres 86/86, pnpm check raíz exit 0 (intento 1)/lint/format:check exit 0
- [x] **T10.13** · `feat(warranty): transfer replacement coverage` · depende de: T10.12 · Reemplazo total/parcial, remaining/restart/manual, nueva garantía, referencias, cadena; PG. — hecho 2026-12-27 · commits 3e80e6b + 69c9cb3 + fixes 6d0a837 + 956ebfd + e6552b1 + c95cd05 + 30c2791 · PR #108 · revisión nativa segunda ronda aprobada (review-a897fa7cda84e4d3, con R3-001 corregido) · gates: core 187/187, postgres 98/98, pnpm check raíz exit 0 (intento 1)/lint/format:check exit 0
- [x] **T10.14** · `feat(warranty): publish claim resolution execution events` · depende de: T10.13 · Eventos de reclamo/decisión/ejecución; adaptador/traducción host documentada, contratos con WorkOrder/Billing/Documents. — hecho 2026-12-27 · commits cdde780 + 6cfe4e6 + 49ca0e3 + fixes revisión dueño c87e271 + b46ea19 + corrección nativa 7122b61 · PR #109 · revisión nativa aprobada (review-2404f6b8ca92268a, review-8f6f28a090e49494, review-b3eba30c63aa62ae, review-afaf26f0bad9726e) · gates: core 198/198, postgres 105/105, pnpm check raíz exit 0 (intento 1)/lint/format:check exit 0
- [x] **T10.15** · `feat(warranty): complete warranty public api and read models` · depende de: T10.14 · Fachada, DTO, filtros, cursor, permisos de host, API export test, esquema y contratos. — hecho 2026-12-28 · commits cb85e18 + e230d4e + 7d471cd + f9f61dc + 010c5ad + fixes e2da0ad + ba204b2 + revisión dueño dc547ce + 95e3ded + 6b08136 · rama feat/warranty-t10-15-slices · revisión nativa por slices core/PG/fix aprobada (review-52c0fc87f05d9f47, review-e0bc6b95fba74dca, review-a54f016a60b458d7) · gates: core 209/209, postgres 108/108, pnpm check raíz exit 0 (intento 2)/lint/format:check exit 0
- [x] **T10.16** · `feat(warranty): verify warranty release readiness` · depende de: T10.15 · E2E completos, stress/bench reproducibles, docs/readiness, migraciones y gates. — hecho 2026-12-30 · commits 7d3d480 + c907e2c + 569a645 + 9b5834e + 81b2ce7 + c39be23 + d513aee + 01112c1 + e5684b9 · PR #111 mergeada main 5d2ac7b · tuning post-merge d4e5c2e + 8f37aee (PR #112 abierta: prefiltro estados raros terminated ~89 ms, durable bench, 1M verificado) · gates: core 216/216, postgres 122/122, pnpm check raíz exit 0/lint/format:check exit 0 · bench d4e5c2e 10k/100k/1M/durable 0 errores; CI bloqueado por billing GitHub

## T11 · Plataforma SaaS — host (fuera de este monorepo)

Plan: `odd/tasks/plataforma-saas.md` · Issue: [#67](https://github.com/pazos-dev/engines/issues/67) · Fase 6 (contratos en fase 1) · Specs S10, S15 · depende de: T2 y
del contrato de Identity · Superficie: repositorio/servicio del host · Abiertos: 6.

- [ ] **T11.1** · `feat(platform): model plans, features and entitlements` — tipos y contratos de `Feature`, `Plan`, `Subscription`, `Entitlement`, `UsageLimit`, `UsageRecord`, `TenantConfiguration`, `Provisioning` en el host, según `docs/saas-contracts.md`; tests de `puede = permiso AND entitlement` y resolución de límites. (Los contratos documentales previos son T2.4.)
- [ ] **T11.2** · `feat(platform): add subscription lifecycle and overrides` — estados de suscripción, vencimientos, overrides de límites, cortes por suspensión sin borrar datos; tests.
- [ ] **T11.3** · `feat(platform): add idempotent tenant provisioning` — alta idempotente (Identity + settings + semillas por dominio), suspensión/cancelación y reintentos; tests de aislamiento y de contrato con Identity.
- [ ] **T11.4** · `feat(platform): add saas admin and usage metering` — administración de empresas/suscripciones/incidencias y registro de consumo (`UsageRecord`/`UsageLimit`); tests.
- [ ] **T11.5** · `docs(platform): document saas lifecycle and entitlements` — documentación del host y de contratos con Identity; verificación final.

## T12 · Servicios transversales del host — host (fuera de este monorepo)

Plan: `odd/tasks/servicios-transversales-host.md` · Issue: [#68](https://github.com/pazos-dev/engines/issues/68) · Fase 3+ según servicio · Spec S14 · depende de: T2 ·
Superficie: repositorio/servicio del host · Abiertos: 6.

- [ ] **T12.1** · `docs(infra): define documents service contract` — contrato de Documents: metadatos, URLs firmadas, referencias opacas desde Billing/Warranty/WorkOrder, aislamiento y cuotas; implementación base de object storage en el host.
- [ ] **T12.2** · `feat(fiscal): add fiscal port adapter and reconciliation` — contrato del `FiscalPort`, adaptador del país decidido o stub/manual, máquina de reconciliación por consulta; tests con respuestas/timeouts simulados.
- [ ] **T12.3** · `feat(reporting): add host sql views and cursors` — vistas SQL de reporting cross-schema con paginación por cursor y tests de aislamiento; ventas, rentabilidad, rotación y rendimiento.
- [ ] **T12.4** · `feat(notifications): add notification delivery from outbox` — correo, WhatsApp y avisos internos con plantillas, reintentos y registro de envío.
- [ ] **T12.5** · `feat(ops): add observability, backups, rate limiting and saas admin` — métricas/trazas con tenant, política de backups con prueba de restauración, rate limiting por empresa y backoffice de administración SaaS.

## T13 · Contabilidad adopta el kernel Money — `engines/contability`

Plan: `engines/contability/odd/tasks/money-kernel-adoption.md` · Issue: [#69](https://github.com/pazos-dev/engines/issues/69) · Fase 1 (después de T1) · Spec S11 ·
depende de: T1 · Abiertos: 2.

- [x] **T13.1** · `refactor(contability): use the shared money kernel` — dependencia `@pazos-dev/money`, re-exports/adaptadores en `core/domain/shared/money/`, `MoneyFactor` con `INVALID_FACTOR`, eliminación de la copia duplicada, tests de paridad y gates completos. — hecho 2026-12-17 · commit 05be784

## T14 · WorkOrder — evolución del dominio — `engines/workorder`

Plan: `engines/workorder/odd/tasks/workorder-evolution.md` · depende de: T9 (hecha) · **plan en revisión**; no se implementa sin aprobación.

- [ ] **T14.1** · `feat(workorder): separate rejected from cancelled lines`
- [ ] **T14.2** · `feat(workorder): add wait codes, priority and order responsible`
- [ ] **T14.3** · `feat(workorder): add line kinds and order dimensions`
- [ ] **T14.4** · `feat(workorder): track quote references`
- [ ] **T14.5** · `feat(workorder): add typed notes and structured diagnosis`
- [ ] **T14.11** · `feat(workorder): add device inspections`
- [ ] **T14.6** · `feat(workorder): add quality control results`
- [ ] **T14.7** · `feat(workorder): add template workflows and requirements`
- [ ] **T14.8** · `feat(workorder): add device access type`
- [ ] **T14.9** · `feat(workorder): add order summaries`
- [ ] **T14.10** · `test(workorder): verify evolution scenarios and upgrade`

---
