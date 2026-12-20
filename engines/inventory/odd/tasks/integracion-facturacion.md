# Inventory — integración con facturación y endurecimiento

Documento de sesión de la tarea T6 del plan maestro `odd/tasks/erp-modular.md`: cambios en
`engines/inventory` para soportar el flujo reserva→emisión→consumo de Billing y cerrar brechas ya
relevadas en `docs/engine-fit-system-tech-v2.md` (limitaciones 6 y 9, D13). Estado: T6 completa
(T6.1–T6.4 hechas el 2026-12-20); entrega (push/PR) pendiente de decisión del dueño.

## Cómo retomar

- Tarea **T6** · Spec **S6** · Fase 3 (puede arrancar en paralelo a T3/T4) · depende de T2
  (`docs/multiempresa.md`, `docs/outbox-inbox.md`, `docs/migraciones.md`).
- Superficie de edición: `engines/inventory/**`.
- Leer este documento completo hasta `## Log`. Inventario sigue siendo verdad física y de cantidades:
  no agrega dinero, costos, proveedor ni compras (D9, D12 del fit).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S6** — Reservar existencias antes de emitir y coordinar con procesos persistentes:
  > "No emitiría la factura antes de reservar el stock"
  > "Si la emisión falla, se libera la reserva cuando corresponda. Si una operación posterior falla,
  > se reintenta sin duplicar movimientos."
  > "Para ello utilizaría un **Transactional Outbox** y un coordinador persistente en el host, no una
  > simple sucesión de llamadas que pueda perderse si el servidor se reinicia."

## Decisiones heredadas del plan maestro

- **D2** — Multiempresa por ámbito de adaptador: `SET LOCAL` por transacción, RLS `ENABLE` + `FORCE` +
  `USING`/`WITH CHECK`, `company_id` en toda tabla; tests de aislamiento sobre conexión reutilizada.
- **D5** — En el monolito, reserva confirmada y emisión van en la misma unidad de trabajo: los
  adapters comparten la transacción del pool (patrón de D17 del fit). La compensación y el TTL son
  red de seguridad.
- **D6** — Factura ≠ entrega: la reserva apunta a un documento de demanda por `reference` opaca; el
  consumo se hace en la entrega/remito o mostrador; entregas parciales posibles.
- **D17** — Migraciones versionadas `up`/`down`, schema SQL en el repo, tests de concurrencia y
  aislamiento.

## Decisiones de la sesión (2026-12-20)

- **Q1 · Confirmación** — la reserva gana un estado explícito `confirmed`: transiciones
  `active → confirmed → consumed | released`; `confirm` es idempotente sobre `confirmed` y falla con
  transición inválida sobre estados terminales. El barrido (`sweepExpired`/`expireDue`) expira solo
  reservas `active` vencidas y nunca toca `confirmed`. `confirmed` sigue reteniendo stock (descuenta
  disponibilidad igual que `active`). Se mantiene `active → consumed` directo (consumo total en un
  movimiento, compatible con la suite actual) y `confirmed → released` para la compensación de
  Billing. Requiere ampliar el `check` de estado en Postgres (migración nueva) y `ReservationStatus`.
- **Q2 · Reference** — `reference` sigue siendo un string opaco libre (trim, no vacío), sin formato
  impuesto; puede haber N reservas por documento (una por línea/artículo), ya cubierto por el índice
  no único `(company_id, reference)`.
- **Q3 · Transacción compartida** — se mantiene el patrón actual: el caller abre
  `session.transaction(...)` sobre una `PgSession` y comparte la sesión (`InventoryDb.fromSession`)
  para que otro motor (Billing) se una a la misma unidad de trabajo. No se exporta handle nuevo; T6.3
  lo documenta y lo cubre con una prueba de integración (reserva + emisión en la misma unidad,
  rollback libera, reintento no duplica).
- **Q4 · Consumo parcial** — entra en T6.2: `Reservation` lleva cantidad restante (columna nueva en
  Postgres, migración); un movimiento descuenta su cantidad de la reserva que matchea
  `reference` + artículo + depósito y la reserva pasa a `consumed` cuando la restante llega a cero.
  Un movimiento consume como máximo una reserva; si la restante no alcanza, error nombrado.

## Alcance

### 1. RLS y migraciones

- RLS: `FORCE ROW LEVEL SECURITY` y políticas con `USING` y `WITH CHECK` (hoy hay `enable` y `using`
  sin `with check`, limitación 6 del fit); rol de aplicación no owner ni `BYPASSRLS`.
- Migraciones versionadas `up`/`down` con schema SQL en el repo, sin `DROP SCHEMA` productivo
  (limitación 3 / D13 del fit).
- Tests de aislamiento entre dos empresas sobre una conexión reutilizada del pool y de creación del
  schema desde cero con las migraciones.

### 2. Reservas y flujo con Billing

- Reserva ligada a `reference` opaca (documento de demanda): `reserve`, `release`, `consume` y
  `sweepExpired` con idempotencia por referencia/línea; errores nombrados.
- Barrido de reservas vencidas (limitación 9 del fit): expira solo `active` vencidas y nunca toca
  `confirmed`.
- Semántica de confirmación/consumo: el adaptador de Billing reserva antes de emitir, confirma al
  emitir y consume/libera después (parcial o total), sin duplicar movimientos ni reservas al
  reintentar.
- Patrón de transacción compartida del adaptador (`transaction` se une a la abierta por quien llama)
  verificado para que Billing e Inventory commiteen juntos reserva y emisión; cuando un motor se
  extraiga a servicio, se pasa a lease + coordinador (D5).
- Movimientos siguen registrándose solo por `MovementCommands.register` (histórico + stock +
  settlement de reserva en la misma unidad de trabajo).

### 3. Fuera de alcance

Dinero, costos, valuación (Valuation), compras, proveedor, garantías, documentos, precios. No se
cambia el modelo de lotes ni FIFO/FEFO en esta tarea.

## Tasks

- **T6.1** · D2, D17 · worker · `fix(inventory): force row level security and version schema` —
  verificar y cerrar huecos sobre lo ya existente (RLS `FORCE` con `USING` y `WITH CHECK`, rol de app
  sin `BYPASSRLS`, migraciones `up`/`down` con ledger, tests de aislamiento y de schema desde cero);
  agregar `003-reservation-reference.{up,down}.sql` si hay bases creadas con el baseline anterior.
- **T6.2** · S6 · worker · `feat(inventory): tie reservations to demand references` — estado
  `confirmed` y `confirm` idempotente; barrido solo sobre `active` vencidas; consumo parcial con
  cantidad restante (`reservation.remaining_quantity` + migración) y error nombrado si no alcanza;
  `release`/`consume` dentro de `UnitOfWork`; `updateStatus` condicional por estado; errores
  nombrados; tests de concurrencia de la última unidad y consumo repetido.
- **T6.3** · S6 · worker · `feat(inventory): verify shared transaction with billing flow` — prueba de
  integración del patrón de transacción compartida (misma `PgSession`/`InventoryDb.fromSession`,
  reserva + emisión en la misma unidad de trabajo, rollback libera, reintento no duplica) y ajustes
  mínimos del adaptador si hacen falta.
- **T6.4** · S6 · worker · `docs(inventory): document reservation contract for billing` — README con
  contrato de reservas/confirmación/consumo parcial por referencia, semántica del barrido, errores y
  requisitos de migración/RLS; verificación final de gates y suite existente verde.

## Verificación

Suite existente del motor verde más tests nuevos de RLS, concurrencia (última unidad, consumo
repetido), migraciones y transacción compartida; gates completos de la raíz.

## Abiertos

Ninguno. Los tres puntos se cerraron el 2026-12-20 en `## Decisiones de la sesión`.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T6.
- **L2** — 2026-12-20 · Decisiones del dueño para cerrar los abiertos antes de T6.1: (1) estado
  explícito `confirmed` para la reserva, barrido solo sobre `active` vencidas; (2) `reference` opaca
  libre, N reservas por documento; (3) mantener `PgSession` + `InventoryDb.fromSession` como patrón
  de transacción compartida y probarlo en T6.3; (4) consumo parcial en T6.2 con cantidad restante.
  Evidencia del árbol: T6.1 (FORCE + WITH CHECK, migraciones 001/002, runner con ledger, tests) y
  parte de T6.2 (`reference`, `findByReference`, `sweepExpired`) ya existen; faltan migración de
  `reservation.reference`, `confirm`, consumo parcial, `release`/`consume` dentro de `UnitOfWork` y
  `updateStatus` condicional por estado.
- **L3** — 2026-12-20 · T6.1 verificado sin cambios de código: `pnpm check` en `engines/inventory`
  verde (typecheck + build + `packages/postgres` 242/242, incluidos `rls-force.test.mjs`,
  `migrations.test.mjs`, `application-role.test.mjs`, `isolation*.test.mjs`). `reservation.reference`
  está en el baseline desde el import (`06-reservation.sql`, sin cambios desde `832dfc4`) y el harness
  de migraciones vino después (`447e7d4`); una base legacy (baseline menos 001 y 002) ya la tiene, así
  que no hace falta migración `003`. RLS `FORCE` + `USING`/`WITH CHECK` en las 7 tablas, guardia de
  rol de app y ledger con tests fresh/legacy/roundtrip/broken: todo ya presente.
- **L4** — 2026-12-20 · T6.2 implementada en commit 44c5336 (`feat(inventory): tie reservations to
  demand references`): estado `confirmed` + `confirm`, consumo parcial por `remainingQuantity`,
  `release`/`consume`/`confirm` dentro de `UnitOfWork`, `updateStatus`/`consume` condicionales,
  bloqueo de par en `reserve`, migración `003-reservation-confirmed` y tests. Verificación observada:
  inventory `pnpm check` (core 540/540, postgres 254/254) y gates de la raíz verdes. Revisión nativa
  (lineage `review-077bd09f0f2c6e3c`, tier high, presupuesto de corrección 200): devolvió 5 críticos
  (idempotencia de `reserve` con lock, `false` de `moveTo` en carrera, `includeExpired` sin
  descuento); corrección acotada de 199 líneas de diff amendeada en el mismo commit y validada por el
  validador dirigido; revisión aprobada y ack quemado (`gentle-ai.review-acknowledged/v1`).
  Advisories informativas: R1-001, R2-001..R2-004, R4-003 (no bloquean).
- **L5** — 2026-12-20 · T6.3 hecha en commit 098e23e (`feat(inventory): verify shared transaction with
  billing flow`): prueba de integración en `packages/postgres/tests/shared-transaction.test.mjs`
  (281 líneas, solo tests; sin cambios de producción ni huecos de adaptador) con 4 casos — reserva,
  confirmación, marcador de emisión y movimiento de salida en una sola `session.transaction` (vía
  `InventoryDb.fromSession`), rollback tras fallo de emisión que libera todo, reintento tras commit
  sin duplicar movimiento ni stock, y entrega parcial que deja la reserva `confirmed` con restante.
  Verificación observada: inventory `pnpm check` (core 540/540, postgres 258/258) y gates de la raíz
  verdes. Assess nativo: tier `medium`, 281 líneas, `reviewDue: false` (`under_budget`), sin verifier
  independiente.
- **L6** — 2026-12-20 · T6.4 hecha en commit 151987f (`docs(inventory): document reservation contract
  for billing`): README de `packages/core` y `packages/postgres` actualizados con el contrato de
  reservas para Billing — estados y `confirmed`, invariantes de `remainingQuantity`, comandos
  idempotentes/CAS, consumo parcial, semántica de lector/escritor, catálogo de errores, esquema,
  migración `003-reservation-confirmed`, requisitos de RLS/rol y transacción compartida con puntero a
  `tests/shared-transaction.test.mjs`. Estructura verificada en readback (encabezados y términos
  clave presentes, prosa en español); gates de la raíz verdes (inventory core 540/540, postgres
  258/258). Assess nativo: riesgo `passive`, `reviewDue: false` (`passive`, solo readback
  estructural, sin tests). **T6 completa**: T6.1 `b2adce7`, T6.2 `44c5336` (revisión nativa aprobada
  `review-077bd09f0f2c6e3c`), T6.3 `098e23e`, T6.4 `151987f`. Cortes de slice de la rama
  `feat/inventory-t6`: T6.1 `b2adce7`/`24a53f5`, T6.2 `44c5336`, cierres documentales
  `fe83611`/`9c20bc0`, T6.3 `098e23e`, T6.4 `151987f` + cierre. Entrega (push/PR) pendiente de
  decisión del dueño.
- **L7** — 2026-12-20 · Correcciones de la revisión de la PR #78 (commit d6b91e2, `fix(inventory):
  address PR #78 review findings`), 795 líneas de diff: backfill de `expired` en la 003 con
  `quantity` (`includeExpired` sigue descontando) y `down` de 003 con guarda que rechaza revertir si
  hay confirmadas o consumo parcial; `reservationId` opcional en `Movement`/DTO con columna
  `movement.reservation_id` y migración `004-movement-reservation`, selección explícita/ambigua/
  target no abierto con errores nombrados (`ReservationTargetNotOpenError`,
  `ReservationSelectionAmbiguousError`); `consume` rechaza cantidades no positivas en Postgres y en
  el store en memoria (contrato); tests de backfill con filas legacy, rollback guardado, selección
  explícita y roundtrip de migraciones; READMEs actualizados. Verificación observada: inventory
  `pnpm check` (core 552/552, postgres 267/267) y gates de la raíz verdes. Revisión nativa (lineage
  `review-7112087bea20e97c`, tier high por escalado de migración/persistencia): aprobada al primer
  paso y ack quemado (`gentle-ai.review-acknowledged/v1`); advisories informativos no bloqueantes
  R2-001, R3-001, R3-002, R4-001.
