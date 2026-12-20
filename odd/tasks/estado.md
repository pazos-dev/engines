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

- **T5** · Billing — `engines/billing/odd/tasks/billing.md` · Issue [#61](https://github.com/pazos-dev/engines/issues/61) (Fase 3).
  T6 Inventory completa (T6.1–T6.4, 2026-12-20: `b2adce7` · `44c5336` · `098e23e` · `151987f`). Sigue T5 Billing: depende de T1, T2, T3, T4 y T6 (cumplidos); el plan quedó detallado con los 7 abiertos como propuestas DB1–DB7 a confirmar en la revisión de la PR del plan.

## Orden por fases

- **Fase 1 · Fundamentos**: T1 Money kernel · T2 Arquitectura transversal (docs) · T13 Contabilidad
  adopta el kernel (después de T1).
- **Fase 2 · Maestros comerciales**: T3 Party · T4 Pricing (depende de T1 y T2).
- **Fase 3 · Facturación e integración**: T6 Inventory (puede arrancar en paralelo a T3/T4) · T5
  Billing (depende de T1, T2, T3, T4 y T6) · T10.1–T10.4 Warranty (políticas y garantías otorgadas) ·
  T12 servicios del host según servicio.
- **Fase 4 · Tesorería y valuación**: T7 Valuation (depende de T1, T5 y T6) · T8 Treasury (depende de
  T1 y T5).
- **Fase 5 · Órdenes de trabajo y reclamos**: T9 WorkOrder (depende de T2, T3 opcional y T6) ·
  T10.5–T10.6 Warranty (reclamos, depende de T9).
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

Plan: `engines/billing/odd/tasks/billing.md` · Issue: [#61](https://github.com/pazos-dev/engines/issues/61) · Fase 3 · Specs S1, S5, S6, S8, S9, S10 · depende de:
T1, T2, T3, T4 y T6 · Abiertos: 7 propuestas (DB1–DB7) a confirmar en la revisión de la PR del plan.

- [ ] **T5.1** · `feat(billing): scaffold billing engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- [ ] **T5.2** · `feat(billing): add document, line and tax domain` — documento, líneas, snapshots, estados borrador/emitido, totales, `TaxDefinition`, política de redondeo congelada, errores y tests de inmutabilidad.
- [ ] **T5.3** · `feat(billing): add sale numbering and credit/debit notes` — series por tipo y punto de venta, reglas de NC/ND contra saldo, numeración determinista y tests de límites.
- [ ] **T5.4** · `feat(billing): add sale draft, reservation and issue use cases` — comandos de venta, puerto de reserva/consumo con Inventory, emisión idempotente y outbox de asiento/garantía/entrega; tests de fallo de emisión y replay.
- [ ] **T5.5** · `feat(billing): add purchase use cases and cost components` — factura de compra con número de proveedor, número interno de recepción, componentes de costo, impuestos de compra y pedido de ingreso a Inventory; tests.
- [ ] **T5.6** · `feat(billing): add posting jobs and accounting mapping` — jobs de posteo `pendiente/contabilizado/fallido`, mapeo por empresa, claim/replay idempotente, pedido de asiento desde el outbox y tests de reintento sin duplicado.
- [ ] **T5.7** · `feat(billing): add fiscal port and emission state machine` — interfaz `FiscalPort`, estados `solicitando/emitida/rechazada`, reconciliación por consulta tras timeout y doble de pruebas.
- [ ] **T5.8** · `feat(billing): persist billing in postgres with rls and locks` — schema `billing`, migraciones, RLS, locks de series, outbox e idempotencia; tests de integración, concurrencia de numeración y paridad.
- [ ] **T5.9** · `docs(billing): document sales, purchases, posting and fiscal contracts` — README con modelo, puertos, errores, esquema y contratos con host, Inventory, Contabilidad, Warranty y Valuation; verificación final de gates.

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
Abiertos: 5.

- [ ] **T7.1** · `feat(valuation): scaffold valuation engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- [ ] **T7.2** · `feat(valuation): add average and fifo costing domain` — configuración de método, capas FIFO, promedio ponderado, cálculo de costo de venta, ajustes append-only y errores; tests con el ejemplo 10×100 + 10×150 = 20 a 125 y costo de venta/margen.
- [ ] **T7.3** · `feat(valuation): add costing commands, queries and memory adapter` — registro idempotente de ingresos/salidas desde referencias opacas, ajustes, consultas de costo unitario/valor/costo de ventas; tests de contrato.
- [ ] **T7.4** · `feat(valuation): persist valuation in postgres with rls` — schema, migraciones, RLS, idempotencia y tests de concurrencia/paridad/aislamiento.
- [ ] **T7.5** · `docs(valuation): document methods, events and contracts` — README con modelo, puertos, errores y contrato con Billing/Inventory/host; verificación final de gates.

## T8 · Treasury — `engines/treasury`

Plan: `engines/treasury/odd/tasks/treasury.md` · Issue: [#64](https://github.com/pazos-dev/engines/issues/64) · Fase 4 · Spec S9 · depende de: T1 y T5 · Abiertos: 6.

- [ ] **T8.1** · `feat(treasury): scaffold treasury engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- [ ] **T8.2** · `feat(treasury): add accounts, payments and allocation domain` — cajas, cuentas bancarias, cobros, pagos, anticipos, imputaciones; invariantes de saldo, anulaciones y errores; tests.
- [ ] **T8.3** · `feat(treasury): add commands, queries and memory adapter` — comandos de cobro/pago/imputación/anulación/conciliación, consultas de saldo derivado y movimientos; tests de contrato e idempotencia.
- [ ] **T8.4** · `feat(treasury): persist treasury in postgres with rls` — schema, migraciones, RLS, constraints de sobre-imputación, tests de concurrencia/paridad/aislamiento.
- [ ] **T8.5** · `docs(treasury): document boundary with billing and derived balance` — README con modelo, puertos, errores y contrato con Billing/host; verificación final de gates.

## T9 · WorkOrder — `engines/workorder`

Plan: `engines/workorder/odd/tasks/workorder.md` · Issue: [#65](https://github.com/pazos-dev/engines/issues/65) · Fase 5 · Spec S17 · depende de: T2, T3 (opcional) y
T6 · Abiertos: 6.

- [ ] **T9.1** · `feat(workorder): scaffold workorder engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- [ ] **T9.2** · `feat(workorder): add work order aggregate and snapshots` — orden, estados/transiciones, cliente y equipo snapshot, tareas, líneas de servicio/repuestos con ids opacos, errores y tests.
- [ ] **T9.3** · `feat(workorder): add commands, queries and memory adapter` — alta, asignación de técnico, diagnóstico, cambio de estado, consumo de repuestos, consultas con cursor; tests de contrato.
- [ ] **T9.4** · `feat(workorder): persist workorders in postgres with rls` — schema, migraciones, RLS, índices; tests de integración, paridad y aislamiento.
- [ ] **T9.5** · `docs(workorder): document model, ports and warranty/billing links` — README con modelo, transiciones, puertos, errores y contratos opacos con Warranty/Billing/Documents; verificación final de gates.

## T10 · Warranty — `engines/warranty`

Plan: `engines/warranty/odd/tasks/warranty.md` · Issue: [#66](https://github.com/pazos-dev/engines/issues/66) · Fase 3 (T10.1–T10.4) y Fase 5 (T10.5–T10.6) · Spec
S8 · depende de: T2, T3 y T5; T9 para reclamos · Abiertos: 6.

- [ ] **T10.1** · `feat(warranty): scaffold warranty engine packages` — `AGENTS.md`, `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- [ ] **T10.2** · `feat(warranty): add warranty policy and granted warranty domain` — `WarrantyPolicy`, `WarrantyGrant`, snapshot de política, `startsOn`, `startsAt`/`endsAt`, override con razón, estados y errores; tests.
- [ ] **T10.3** · `feat(warranty): add policy and grant commands, queries and memory adapter` — alta de políticas, consulta por `sellableId`/vigencia, creación idempotente de garantía desde outbox, consultas por serie/cliente/documento; tests de contrato.
- [ ] **T10.4** · `feat(warranty): persist warranties in postgres with rls` — schema, migraciones, RLS, índices, unique de dedupe de outbox; tests de integración, paridad y aislamiento.
- [ ] **T10.5** · `feat(warranty): add claims and resolutions` — `WarrantyClaim`, `WarrantyResolution`, estado/tramitación, vínculo opaco con WorkOrder y evidencia opaca de Documents; tests de vigencia y resolución única.
- [ ] **T10.6** · `docs(warranty): document policies, granted warranties and claims` — README con modelo, puertos, errores, esquema y contrato con Billing/WorkOrder/host; verificación final de gates.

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
