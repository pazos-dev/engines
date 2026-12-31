# Treasury — motor de tesorería

Documento de sesión de la tarea T8 del plan maestro `odd/tasks/erp-modular.md`: motor de tesorería en
`engines/treasury` con `@pazos-dev/treasury-core` y `@pazos-dev/treasury-postgres`. Estado: plan
escrito; decisiones DT1–DT6 aprobadas (2026-12-30) y `## Abiertos` cerrado; T8.1 hecha (`444b290`);
T8.2 hecha (`af4a0eb`); T8.3 hecha (`c846531`); T8.4 hecha (`c6d3fe0`); T8.5 hecha (`79b018e`);
T8 completa. Correcciones del review nativo del slice T8.2 en `99676cb` y `0f90ab5`.

## Cómo retomar

- Tarea **T8** · Spec **S9** · Fase 4 · depende de T1 (Money) y T5 (Billing: obligaciones).
- Superficie de edición: `engines/treasury/**`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro; las
  obligaciones de Billing se referencian por ids opacos (D1).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S9** — Frontera Billing / Tesorería y saldo derivado:
  > "El documento emitido establece una obligación de pago. Tesorería registra cómo se liquida."
  > "El saldo pendiente de una factura debe derivarse de las obligaciones, notas y pagos imputados,
  > evitando tener dos motores que mantengan independientemente el mismo saldo."

## Decisiones heredadas del plan maestro

- **D1** — Monolito modular; ids opacos y snapshots, sin imports entre motores.
- **D3** — `@pazos-dev/money` para importes y redondeo.
- **D13** — Treasury es dueño de la liquidación: cobros, pagos, cajas, cuentas bancarias, anticipos,
  imputaciones y conciliación. Billing es dueño de las obligaciones (comprobantes, notas, cuotas y
  vencimientos). El saldo es una vista derivada (proyección o vista SQL del host), nunca una verdad
  guardada en dos motores.
- **D16** — Superficie exclusiva `engines/treasury/**`.
- **D17** — Migraciones versionadas y tests de concurrencia/idempotencia.

## Modelo y contrato

- **Cajas y cuentas bancarias** — `CashAccount`/`BankAccount` con moneda, estado y saldo? (el saldo de
  caja/banco se deriva de movimientos; ver `## Abiertos`), identificación opaca de cuenta contable si
  corresponde.
- **Cobros y pagos** — `Payment`/`Receipt` con `partyId` opaco, cuenta opcional, método/medio,
  fecha, importe `Money`, moneda, referencia externa opcional, estado; idempotencia por clave de pago
  y cobro. Si hay cuenta, el movimiento exige que exista, esté `active` y comparta moneda; en
  Postgres el trigger `treasury.enforce_movement_account()` lo serializa con el cierre de cuenta.
- **Anticipos** — cobros/pagos sin obligación asignada, disponibles para imputación futura.
- **Imputaciones** — `Allocation` que asigna un pago/anticipo (`payable`) o un cobro/anticipo
  (`receivable`) a una obligación opaca de Billing (dirección, documento, cuota, vencimiento, nota y
  `obligationAmount` bruto) en parte o totalmente; una imputación no excede el monto bruto de la
  obligación ni el monto disponible del pago, y lleva clave idempotente durable propia.
- **Conciliación** — registro de conciliación bancaria/extractos como estado posterior (definir
  alcance inicial en `## Abiertos`); anulaciones por movimiento inverso, no por edición.
- **Consulta de saldo derivada** — `obligationAmount` de la obligación menos notas y pagos
  imputados; el cálculo puede vivir en una vista SQL del host o en un read model de Treasury, pero
  no se guarda como verdad duplicada en ambos motores. `treasury.derived_balances` es solo una
  posición Treasury-side sobre snapshots persistidos con notas = 0; la proyección completa de AR/AP
  la arma el host combinando obligaciones y notas de Billing con imputaciones activas de Treasury.
- **Puertos** — repositorios de cuentas, pagos, imputaciones y conciliación; el host coordina la
  lectura de obligaciones de Billing.
- **Outbox** — eventos posteriores (actualización de vista de saldo, asientos si se decide) siguen
  `docs/outbox-inbox.md` si Treasury los produce.

## Invariantes

- Suma de imputaciones de un pago o cobro ≤ su monto; imputaciones a una obligación ≤ su
  `obligationAmount` bruto (pago → obligación `payable`, cobro → obligación `receivable`).
- Anulación por movimiento inverso con motivo; nunca editar un pago o imputación ya registrado.
- Idempotencia por clave de pago/cobro y por clave durable de imputación (independiente del TTL de
  idempotencia); reintento no duplica movimiento ni imputación.
- El saldo pendiente de una factura es derivado (obligación de Billing, notas y pagos imputados), no
  un campo de verdad propio de Treasury; `treasury.derived_balances` no es una vista AR/AP completa
  (notas = 0) y el host combina las notas de Billing en la proyección completa.
- Moneda: sin convertir importes implícitamente; si hay pago en otra moneda, decidir si se rechaza o
  se registra tipo de cambio congelado (ver `## Abiertos`).

## Fuera de alcance

Integraciones bancarias y medios de pago reales; facturación comercial (Billing) y documentos;
suscripciones SaaS y su cobro; asientos contables (Contabilidad) salvo contrato a definir; préstamos,
gestión de inversiones o flujo de caja proyectado (posible Reporting).

## Adaptador Postgres

- Schema `treasury`, migraciones `up`/`down`, RLS `ENABLE` + `FORCE` + `USING`/`WITH CHECK` (D2), con
  `company_id` en toda tabla; claves de idempotencia; constraints que impidan sobre-imputación bajo
  concurrencia.
- Adaptador en memoria con paridad; tests de concurrencia (dos cobros imputando a la misma factura),
  anulación, idempotencia y aislamiento.
- `runRead`/`readTransaction` abren `REPEATABLE READ READ ONLY` para consultas compuestas y
  `treasury.outbox_delivery` materializa el estado de entrega con RLS y políticas de coordinador
  (`docs/outbox-inbox.md`).

## Tasks

- **T8.1** · S9 · worker · `feat(treasury): scaffold treasury engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- **T8.2** · S9 · worker · `feat(treasury): add accounts, payments and allocation domain` — cajas,
  cuentas bancarias, cobros, pagos, anticipos, imputaciones; invariantes de saldo, anulaciones y
  errores; tests.
- **T8.3** · S9 · worker · `feat(treasury): add commands, queries and memory adapter` — comandos de
  cobro/pago/imputación/anulación/conciliación, consultas de saldo derivado y movimientos; tests de
  contrato e idempotencia.
- **T8.4** · S9 · worker · `feat(treasury): persist treasury in postgres with rls` — schema,
  migraciones, RLS, constraints de sobre-imputación, tests de concurrencia/paridad/aislamiento.
- **T8.5** · S9 · worker · `docs(treasury): document boundary with billing and derived balance` —
  README con modelo, puertos, errores y contrato con Billing/host; verificación final de gates.

## Decisiones aprobadas (DT1–DT6)

- **DT1** — Medios y cuentas: un único agregado `Account` con tipo (`cash` | `bank`), moneda,
  estado y referencia contable opaca opcional; `PaymentMethod` como catálogo cerrado (`cash`,
  `transfer`, `card`, `check`, `other`).
- **DT2** — Conciliación bancaria manual por movimiento: se marcan movimientos conciliados con
  referencia de extracto opcional; sin importación de archivos ni cruce automático.
- **DT3** — Anticipos: un pago sin imputación es anticipo; su disponible (monto − imputaciones) se
  aplica a obligaciones futuras de la misma contraparte y moneda; la anulación devuelve disponible.
- **DT4** — Multi-moneda: pago en moneda distinta de la obligación se convierte al imputar con
  `ExchangeRate` del kernel y la cotización queda congelada en el evento.
- **DT5** — El saldo derivado se expone con la misma regla en la consulta del core y en una vista
  SQL del schema `treasury`, sin tabla de saldo como verdad duplicada.
- **DT6** — Treasury emite eventos outbox versionados (movimiento, anulación, imputación) en la
  misma UoW; el host coordina el asiento contable contra Contabilidad.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T8.
- **L2** — 2026-12-30: pedido del dueño: «esta un agenta trabajando en el motor de valuation revisa
  si colocao la issue en el estado de processo si no hazlo y tu vas a seguir con teasure recuerda
  usar las skill de pragmatic programing». T7 ya estaba en curso (tablero e issue #63); esta sesión
  sigue con T8 Treasury (issue #64 pasado a `estado:en-curso`).
- **L3** — 2026-12-30: decisiones del dueño DT1–DT6: cuenta única con tipo y medio cerrado;
  conciliación manual por movimiento; anticipos como disponible del pago; tipo de cambio congelado
  al imputar entre monedas; saldo derivado en consulta del core y vista SQL con la misma regla;
  eventos outbox y asiento en el host. `## Abiertos` cerrado.
- **L4** — 2026-12-30: T8.1 hecha en rama `feat/treasury-engine`, commit `444b290`
  (`feat(treasury): scaffold treasury engine packages`): `AGENTS.md`, `README.md`, `LICENSE`,
  `package.json`, `packages/core` y `packages/postgres` con barriles vacíos y test de API pública,
  más la edición local de la skill `pragmatic-engineering` adaptada a Treasury (DT1–DT6, módulo
  `settlement`). El commit es docs/config predominante (skill y READMEs); sin lógica de dominio.
  Verificación observada: `treasury-core` build/typecheck/test 1/1, `treasury-postgres`
  build/typecheck/test 1/1, `pnpm lint` exit 0, `pnpm format:check` exit 0, `pnpm check` raíz exit 0
  (5m 02s).
- **L5** — 2026-12-30: T8.2 hecha en rama `feat/treasury-t8-2`, commit `af4a0eb`
  (`feat(treasury): add accounts, payments and allocation domain`): dominio `settlement` (Account
  `cash|bank`, Payment/Receipt con clave idempotente, anticipos, Allocation sobre Payment o Receipt
  con tope de disponible y saldo de obligación, conversión con `ExchangeRate` congelada, Cancellation
  inversa con motivo, Reconciliation manual por movimiento, DerivedBalance) y `shared` (DomainError,
  CompanyScope, reglas de texto/fecha/moneda, paginación, IdempotencyLog). Verificación observada:
  `treasury-core` build/typecheck/test 34/34, `pnpm lint` exit 0, `pnpm format:check` exit 0. El
  commit incluye 68 archivos (~3.8k líneas, dominio + tests); es un único slice de task.
- **L6** — 2026-12-30: T8.3 hecha en rama `feat/treasury-t8-3`, commit `c846531`
  (`feat(treasury): add commands, queries and memory adapter`): `application/settlement` con
  `SettlementCommands` (cuenta, cobro, pago, imputación, anulación, conciliación), `SettlementQueries`
  (saldo derivado con la regla del dominio, movimientos con paginación keyset, disponible de
  anticipos, estado de conciliación), puertos en términos de dominio, idempotencia con fingerprint
  canónico SHA-256 y outbox versionado (`payloadVersion: 1`) en la misma UoW; `adapters/memory` con
  store funcional por empresa. Verificación observada: `treasury-core` build/typecheck/test 55/55,
  `pnpm lint` exit 0, `pnpm format:check` exit 0. 40 archivos nuevos (~4.2k líneas, código + tests).
- **L7** — 2026-12-30: T8.4 hecha en rama `feat/treasury-t8-4`, commit `c6d3fe0`
  (`feat(treasury): persist treasury in postgres with rls`): adaptador `@pazos-dev/treasury-postgres`
  con schema `treasury`, migraciones `0001_init` y `0002_derived_balance_view` (runner con checksum,
  lock consultivo y rollback), RLS `ENABLE` + `FORCE` con `app.company_id`, claves compuestas por
  empresa, triggers de tope de imputación con locks deterministas, idempotencia, outbox transaccional
  (`payloadVersion: 1`) y vista/función SQL del saldo derivado (DT5) sin tabla de saldo; único
  agregado en core: re-export de `Currency`/`Decimal`/`ExchangeRate`/`Money` para rehidratar.
  Verificación observada: `treasury-core` 55/55, `treasury-postgres` 25/25 contra PostgreSQL real
  (bootstrap de base descartable propia), `pnpm lint` exit 0, `pnpm format:check` exit 0. 42
  archivos (~4.5k líneas, código + tests).
- **L8** — 2026-12-30: T8.5 hecha en rama `feat/treasury-t8-5`, commit `79b018e`
  (`docs(treasury): document boundary with billing and derived balance`): README del motor con modelo,
  comandos, puertos, eventos, errores, frontera Billing/host y saldo derivado; README del core
  actualizado. La revisión nativa RDD del slice T8.2 (`review-eaefff0925387330`, lentes risk +
  reliability) encontró 3 hallazgos críticos: tope de obligación no acumulativo, saldo derivado
  ignorando anulaciones del pago/cobro origen e identidad de idempotencia sin operación. Se corrigieron
  en `99676cb`; el validador rechazó la corrección por el diagnóstico de conflicto sin la clave y la
  lineage quedó `escalated`. `0f90ab5` incluye la clave en el diagnóstico, propaga la misma regla a la
  memoria y al SQL (trigger de límites, función y vista de saldo derivado con anulaciones de origen).
  Verificación observada: `treasury-core` 58/58, `treasury-postgres` 25/25 contra PostgreSQL real,
  `pnpm lint` exit 0, `pnpm format:check` exit 0, `pnpm check` raíz exit 0 (4m 03s).
- **L9** — 2026-12-30: verificación independiente (`gentle-ai-verify`, `Risk: item 3`) sobre el rango
  `b2596b4..9285b6d`: gates verdes (core 58/58, postgres 25/25, lint y format), S9/DT1–DT6/DT8 con dos
  bloqueantes corregidos en `70f7fd0`: (1) el comando `recordAllocation` de memoria solo pasaba
  imputaciones del origen actual, así que no veía el saldo acumulado de la obligación entre orígenes
  distintos — ahora `allocation-operations` combina `listByPayment`/`listByReceipt` con
  `listByObligation`; (2) el precheck `PgAllocationRepository.#assertLimits` contaba imputaciones cuyo
  pago/cobro origen está anulado, en desacuerdo con el trigger/vista SQL corregidos — se alinearon las
  tres ramas de anulación. Tests de regresión agregados en `application/allocation-and-cancellation`
  (tope entre orígenes) y `postgres/derived-balance-view` (anulación de origen libera capacidad en
  payment y receipt). Verificación observada: `treasury-core` 59/59, `treasury-postgres` 26/26,
  `pnpm lint` exit 0 (queda advertencia advisory `max-lines` en el test de aplicación), `pnpm
  format:check` exit 0.
- **L10** — 2026-12-30: PRs encadenadas abiertas: #118 (T8.1 → `main`), #119 (T8.2 → `feat/treasury-engine`), #120 (T8.3 → `feat/treasury-t8-2`), #121 (T8.4 → `feat/treasury-t8-3`) y #122 (T8.5 + fixes → `feat/treasury-t8-4`). Issue #64 cerrada con `estado:hecho`.
- **L11** — 2026-12-30: correcciones del review nativo aplicadas en la rama `feat/treasury-t8-5`:
  (1) schema/migraciones: `allocations.obligation_outstanding_minor` renombrada a
  `obligation_amount_minor`, se agregan `obligation_direction` (`receivable` | `payable`) e
  `idempotency_key` con único `(company_id, idempotency_key)`; trigger de límites y vista/función
  0002 actualizados; trigger `treasury.enforce_movement_account()` (FOR SHARE sobre la cuenta) para
  existencia/estado activo/moneda en altas de pagos y cobros bajo concurrencia; tabla
  `treasury.outbox_delivery` con PK/FK compuesta, RLS forzada, políticas `tenant_isolation` y
  `outbox_coordinator`, grants de `erp_outbox_coordinator` y `down` en orden. (2)
  `PgAllocationRepository.insert` es durable por clave (`alreadyRecorded`) y por id (`idTaken`), con
  locks de origen/obligación y topes sin contar la fila de la misma clave; `ObligationSnapshot`
  rehidrata dirección y monto bruto. (3) `PgSession.readTransaction` y `PgUnitOfWork.runRead` abren
  `REPEATABLE READ READ ONLY` (unión al mismo ámbito, `CompanyScopeMismatchError` si difiere) y las
  consultas compuestas corren ahí. (4) tests contra PostgreSQL real: validación de cuenta y cierre
  concurrente, idempotencia durable de imputaciones con purga de claves, foto repeatable read con
  escritura rechazada, `movements` con estado efectivo, vista/función y `outbox_delivery` con
  RLS/FK. (5) README y plan actualizados con dirección, `obligationAmount` bruto, validación de
  cuenta, idempotencia durable, `runRead`, `outbox_delivery` y alcance acotado de
  `treasury.derived_balances`. Verificación observada: `treasury-core` build OK, `treasury-postgres`
  build y typecheck OK, tests postgres 36/36 contra PostgreSQL real, `pnpm lint` y
  `pnpm format:check` exit 0.
- **L12** — 2026-12-30: correcciones de la revisión externa de las PRs #118–#122 en `18a35869` y `50c9bad8` (ramas encadenadas, punta `feat/treasury-t8-5`): dirección de obligación
  (`ObligationSnapshot.direction` `receivable|payable`; cobro imputa a receivable y pago a payable, tambien con
  `allocations_direction_source_check` en la base); `obligationAmount` como monto bruto de Billing (antes de
  imputaciones de Treasury); validación de cuenta en movimientos (existe, activa, moneda) con trigger
  `enforce_movement_account` y lock `FOR SHARE`; estado efectivo `cancelled` en la consulta `movements`;
  `treasury.outbox_delivery` con RLS, políticas de coordinador y grants; `runRead`/`readTransaction` con
  `REPEATABLE READ READ ONLY`; `Allocation.idempotencyKey` durable con unicidad por empresa y replay/conflicto
  que compara también `documentId`, `installmentId`, `dueDate` y `noteId`; alcance de
  `treasury.derived_balances` documentado como posición de Treasury (snapshot persistido − imputaciones
  activas, notas = 0; la proyección completa CxC/CxP es del host con Billing). Paginación SQL/N+1 y benchmarks
  quedan diferidos a una fase posterior por pedido de la revisión. Verificación independiente sobre
  `b2596b4..50c9bad8`: S9, DT1–DT6 y T8.1–T8.5 `met`; gates core 66/66, postgres 38/38 (PostgreSQL real),
  lint y format verdes.
