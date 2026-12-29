# Warranty — readiness de Fase 3 (T10.9)

Fecha: 2026-12-25 · Rama: `feat/warranty-t10-9` · Base: `main` (`b46e6d0`) · Spec: S8 (DW1–DW12, Fase 3).

Este documento reporta el estado observado de la Fase 3 de Warranty (T10.1–T10.9: políticas, asignaciones,
garantías otorgadas/recibidas, vigencia, consumo de hechos de Billing y outbox de eventos). **La Fase 5
(reclamos, resoluciones, ejecuciones, transferencias, fachada completa y readiness final) no está
implementada** y se documenta como límite explícito; ver T10.10–T10.16 en
[`odd/tasks/warranty.md`](../odd/tasks/warranty.md).

> **Actualización T10.14 (Fase 5, posterior a este reporte de Fase 3):** los eventos de reclamo,
> resolución, ejecución y terminación de cobertura ya están disponibles en el outbox transaccional
> (`warranty.claim-opened`, `warranty.claim-approved`, `warranty.claim-rejected`,
> `warranty.claim-cancelled`, `warranty.claim-resolved`, `warranty.resolution-revised`,
> `warranty.execution-confirmed`, `warranty.coverage-terminated`, `payloadVersion: 1`, con
> `producer = 'warranty'`). `resolution-revised` agrega estado/versión del reclamo y cantidades
> ejecutadas/pendientes por línea; `coverage-terminated` usa solo `executionId` en id/clave para
> evitar colisiones de IDs opacos; `confirmReplacement` acepta `commercialFact` estable para
> correlacionar entregas de reemplazo con Billing y evitar doble garantía; `confirmExecution`
> identifica parciales de WorkOrder por `executionId` (la migración forward `0016` reemplaza la
> unicidad de referencia por la identidad por ejecución). El contrato de adaptación/traducción del
> host para WorkOrder/Billing/Documents vive en [`host-adapter.md`](host-adapter.md). No hay
> broker, worker ni importación de otros motores: el host debe implementar el enrutamiento
> `topic → consumidores`, el inbox durable y los reintentos/reconciliación reales. Este documento
> conserva el reporte observado al cierre de Fase 3 (T10.1–T10.9); las métricas de Fase 5
> corresponden a T10.16.
>
> **Actualización T10.15 (API pública y read models):** la fachada `Warranty`/
> `createWarrantyEngine` y la superficie pública mínima están implementadas; los listados paginados
> (`listPolicies`, `getApplicablePolicies`, `listGrants`, `listCoverage`, `listExpiringGrants`,
> `listClaims`) usan contrato `PageRequest`/`CursorPage`, cursor opaco v1 con checksum y huella de
> colección/filtro/empresa autorizada, orden estable con comparación bytewise/C, límite 50–100 y
> `total` opt-in. El cursor está atado al `CompanyScope` y no es portable entre empresas;
> `listExpiringGrants` exige `at` explícito (sin instante derivado) y su saldo refleja reservas
> activas en ese instante, con paridad memoria/PostgreSQL. La deuda N+1 y de paginación registrada
> al cierre de Fase 3 queda resuelta: PostgreSQL proyecta DTOs con SQL parametrizado/RLS (JOIN para
> aplicabilidad y proyección en lotes para estado derivado) y memoria tiene paridad real verificada.
> Los listados con estado derivado (`listGrants` con `status`, `listCoverage` con `status` y
> `listExpiringGrants`) aún recorren chunks de 250 filas; los filtros SQL-seguros ya se empujan
> (`direction`, `sellableId`, `counterpartyId`, `unitId`, `origin`, `sourceDocumentId`,
> `physicalReference` y cursor keyset `recordedAt`/`id`) y las reglas de `status`/vigencia quedan en
> la proyección de dominio sin duplicarse en SQL. `total: true` es opt-in y puede rescanear el
> conjunto por página. T10.16 debe medir 10k/100k/1M, capturar `EXPLAIN ANALYZE` y empujar los
> filtros SQL-seguros que correspondan con evidencia registrada. La guía de host, permisos, errores y
> esquema está en [`integrator.md`](integrator.md); los eventos siguen en
> [`host-adapter.md`](host-adapter.md).
> Gates observados en esta task: `pnpm check` raíz exit 0 (core 209/209, postgres real 108/108
> incluyendo `read-models.test.mjs`), `pnpm lint` exit 0 (sólo avisos advisory `max-lines`) y
> `pnpm format:check` exit 0. No se declaró release ni se tocó el tablero fuera de `engines/warranty`.

## Estado de tareas

| Task | Estado | Evidencia principal |
| --- | --- | --- |
| T10.1 Scaffold | Hecho | Paquetes `@pazos-dev/warranty-core` y `@pazos-dev/warranty-postgres`, skill local y gates |
| T10.2 Fundamentos | Hecho | IDs opacos, errores, `Quantity`/`Decimal`, `Term` UTC, `CompanyScope`, puertos |
| T10.3 Políticas y asignaciones | Hecho | Políticas versionadas, asignaciones, snapshots congelados y CQRS |
| T10.4 Persistencia multiempresa | Hecho | Migración `0001_init`, RLS forzada, UoW y stores PostgreSQL |
| T10.5 Registro de garantías | Hecho | Migraciones `0002`–`0004`, alta billing/manual/custom/import, evidencia, idempotencia durable |
| T10.6 Activación y vigencia | Hecho | Migraciones `0005`–`0006`, activación diferida, correcciones, anulación, cobertura derivada |
| T10.7 Consumo de hechos Billing | Hecho | Migración `0007`–`0008`, decoder v1, inbox, slices parciales de factura, RLS |
| T10.8 Outbox y eventos | Hecho | Migración `0009`, outbox transaccional, eventos versionados de grants, lease/backoff/requeue |
| T10.9 Readiness Fase 3 | Este documento | E2E real PostgreSQL, documentación parcial y baseline de benchmark |

## Cobertura observada de S8 / Fase 3

- **Políticas y snapshots (DW4)**: políticas versionadas con baja/reactivación lógica, asignaciones por
  sellable/tercero, snapshots congelados por política+versión+tracking o custom autorizados; una política
  desactivada no impide usar snapshots ya congelados en garantías existentes ni elegir candidatos
  inactivos.
- **Sujeto y participantes (DW1–DW2)**: garantías por cantidad exacta (`Decimal`, sin flotantes) o unidad
  física opaca; la misma unidad puede tener garantía `issued` y `received` independientes sin efecto
  cruzado; referencias físicas opcionales; contraparte y evidencia auditada.
- **Registro y orígenes (DW3, DW8)**: orígenes `billing`, `manual`, `replacement` (reservado a T10.13) e
  `import`; alta manual/custom con actor/motivo, importación con fechas históricas separadas de
  `recordedAt` y hecho verificado para `expired`/`annulled`; dedupe durable por hecho de origen e
  idempotencia con replay exacto/conflicto tipado.
- **Activación y vigencia (DW3)**: fechas desconocidas/null quedan `pending` sin inventar `now()`; inicio
  diferido, correcciones auditadas, anulación append-only, intervalo UTC `[startsAt, endsAt)` con clamp de
  mes bisiesto; activaciones parciales por factura derivan cobertura efectiva `pending`/`available` y estado
  por bloque individual `[fechaFactura, finSegunTermino]` (factura de 4 el 5-abr sobre 10 → `pending: 6`,
  `available: 4`; factura de 6 el 6-abr → `pending: 0`, `available: 10`; al vencer el 5-may el primer
  bloque deja 6 disponibles y el 6-may vence el segundo, `available: 0`). Cada `warranty.grant-activated`
  publica el `endsAt` de su propio slice; una garantía anulada rechaza nuevos slices con
  `GrantCancelledError` sin emitir eventos, conservando el replay de hechos ya procesados.
- **Integración Billing por host (DW10)**: decoder puro v1 del tópico
  `billing.warranty-grant-requested` sin importar Billing; entregas/recepción crean `issued`/`received`;
  devoluciones no crean garantía; falta de sellable/snapshot/fecha queda pendiente con error tipado; inbox
  durable con fingerprint y efecto atómico; replay/conflicto/rollback y validación de `companyId` contra
  el `CompanyScope`.
- **Outbox y eventos (DW10)**: `warranty.grant-registered`, `warranty.grant-activated` (incluye cada slice
  parcial con `quantity`/`factId`) y `warranty.grant-cancelled`, con `payloadVersion: 1`, claves
  determinísticas y escritura en la misma UoW que el hecho; sin serializar el agregado ni el snapshot
  completo. Protocolo de entregas con `FOR UPDATE SKIP LOCKED`, lease renovable, backoff exponencial,
  máximo de intentos, requeue manual y resumen derivado del padre; `addDelivery` bloquea el padre antes de
  insertar; entregas `pending` con intentos agotados pasan a `failed` y son recuperables por `requeue`.
- **Persistencia multiempresa (DW9)**: PostgreSQL real con migraciones `0001`–`0009` up/down/reapply,
  schema `warranty`, PK/únicos/FK compuestas por empresa, RLS `ENABLE` + `FORCE`, rol de aplicación sin
  `BYPASSRLS`, rechazo de escrituras cruzadas y pool reutilizado sin fuga de ámbito; coordinador de outbox
  con permisos acotados y sin `BYPASSRLS`.
- **CQRS y DTO (DW11)**: comandos y queries explícitos, DTO planos sin `companyId` (ámbito solo en
  `CompanyScope` del adaptador), fechas ISO UTC y cantidades decimales string; errores tipados por
  concepto; barrel de exports con named exports.

## Gates observados

Comandos ejecutados sobre la rama, previo al commit documental final:

| Gate | Resultado observado |
| --- | --- |
| `pnpm --filter @pazos-dev/warranty-core run build/typecheck/test` | exit 0 · **96/96** tests |
| `pnpm --filter @pazos-dev/warranty-postgres run build/typecheck/test` | exit 0 · **57/57** tests reales PostgreSQL (incluye 8 E2E con subtests) |
| `pnpm exec oxlint engines/warranty` | exit 0 (solo avisos advisory de `max-lines` preexistentes) |
| `pnpm format:check` | exit 0 |
| `pnpm check` raíz | exit 0 en intento 3 con `workspace-concurrency=1` (intentos 1–2 con flakes ajenos de billing-postgres/catalog; core 96/96 y postgres 57/57 verdes) |

El E2E de readiness vive en
[`packages/postgres/tests/e2e-grant-readiness.test.mjs`](../packages/postgres/tests/e2e-grant-readiness.test.mjs)
y cubre en una suite serial contra PostgreSQL real: políticas/asignaciones/snapshots con evidencia,
alta billing/manual/custom/import con idempotencia y eventos, slices parciales cantidad/unidad con
cobertura y eventos, inbox v1 real (atomicidad, replay, conflicto, rollback, `companyId`, devoluciones),
RLS/sin contexto/coordinador, outbox de grant (claim/lease/ack y anulación) y bordes de calendario
(bisiesto/clamp/expiración). Los flujos de Fase 5 listados como brechas quedan explícitamente fuera.

## Baseline de benchmark

Paquete reproducible en [`bench/`](../bench/README.md), sin dependencias nuevas y con reportes
regenerados el 2026-12-26 sobre este worktree (commit base `c911357` con fixes sin commit):
`bench/results/2026-12-25-b46e6d0.md` (full, dataset 10k, concurrencias 1/8/16/32, 3 repeticiones,
320 muestras/caso en queries y >=128 en el resto) y `bench/results/2026-12-25-b46e6d0-100k.md`
(query-only 100k, 1 repetición, 320 muestras/caso). Comando observado:

```bash
node engines/warranty/bench/src/main.mjs --profile=full
node engines/warranty/bench/src/main.mjs --profile=full --scenarios=pg-queries \
  --datasets=100000 --runs=1 --output=engines/warranty/bench/results/2026-12-25-b46e6d0-100k.md
```

Entorno observado: host 8 vCPU / 11.2 GB RAM, Node v26.13.0, PostgreSQL 18.6, semilla PRNG 42,
`fsync=off`, `synchronous_commit=off`, `full_page_writes=off` en clúster descartable local. **Durabilidad
efectiva: no durable (experimental)**; las cifras no representan presupuestos de producción. El reporte
detalla CPU/RAM, versión de PostgreSQL, commit base `c911357` con cambios sin commit del worktree,
método, calentamiento separado, memorias RSS/heap/maxRSS, contención de locks muestreada y **concurrencia
efectiva/workers** verificada por caso (el runner falla como invariante si no alcanza la concurrencia
solicitada). `full` tardó ~3m02s y `100k query-only` ~1m13s.

Resumen de medianas observadas (dataset 10k, concurrencias efectivas 1/8/16/32, 3 repeticiones):

| Escenario | muestras/caso | ops/s mediana [rango] | p50 ms | p95 ms | p99 ms | errores inesperados |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `pg-register-grants` (billing/manual/import + outbox) | >=128 | 334.9 [282.7–341.2] | 21.061 | 68.632 | 94.794 | 0 |
| `pg-activate-grants` (slices 4+6/10 + evento) | >=128 | 85.5 [76.7–87.8] | 73.489 | 383.959 | 481.316 | 0 |
| `pg-queries` (coverage/listados sobre 10k) | 320 | 495.2 [154.2–530.3] | 13.733 | 58.169 | 86.800 | 0 |
| `pg-inbox-consume` (consume/replay/conflicto esperado) | >=128 | 272.4 [220.2–311.2] | 21.181 | 122.978 | 164.775 | 0 (512 conflictos esperados/rep) |
| `pg-outbox-protocol` (claim/lease/ack/requeue) | 129–160 | 229.0 [226.0–233.6] | 26.761 | 99.538 | 122.477 | 0 |
| `pg-queries` (100k query-only, 1 rep) | 320 | 118.5 | 29.427 | 317.291 | 446.251 | 0 |

Contención de locks: 0 muestras con espera y 0 locks no concedidos en todas las corridas. Dataset 1M:
**no ejecutado / Sin verificar** (limitación de recursos/tiempo del host; queda reportado en el Markdown).
Los escenarios de reclamos/resoluciones/ejecuciones/transferencias no aplican en Fase 3 y quedan para
T10.16.

## Límites y contratos no reales

- **Límites al cierre de Fase 3 (superados por T10.10–T10.14)**: en aquel corte Warranty no creaba
  `Claim`, `WarrantyResolution`, `WarrantyExecution`, revisiones, reservas ni transferencias de
  reemplazo; posteriormente T10.14 publica los eventos de reclamo/resolución/ejecución/terminación
  y documenta los contratos de host en [`host-adapter.md`](host-adapter.md). Warranty sigue sin
  ejecutar reparaciones, movimientos de stock, dinero, impuestos ni facturas.
- **Integraciones híbridas vía host**: Billing no se importa; el tópico v1 de entrada se valida con
  fixtures de su forma real y el host traduce hechos. `activateFromInvoiceFact` y
  `activateFromActivationFact` son contratos explícitos del host para hechos que Billing no emite hoy.
  No hay broker, coordinador de outbox ni worker de entrega implementados en el monorepo; el host/coordinador
  es dueño del enrutamiento `topic → consumidores` y del wiring real. Los contratos v1 de salida de
  reclamos/resoluciones/ejecuciones/terminación y las traducciones WorkOrder/Billing/Documents se
  documentan en [`host-adapter.md`](host-adapter.md); los consumidores deben aplicar inbox durable,
  dedupe por `messageId`/clave de negocio, tratar `payloadVersion` desconocido como fallo permanente
  y reconciliar antes de reintentar acciones monetarias o físicas.
- **Documentos y permisos**: `EvidenceReference` guarda IDs opacos; binarios, OCR, acceso documental y
  permisos de usuario son responsabilidad de Documents/host.
- **Deuda técnica de Fase 3 resuelta en T10.15**: `getApplicablePolicies` ya no resuelve políticas
  por N+1 (JOIN/proyección SQL), los listados de políticas/grants/cobertura/reclamos tienen cursor
  keyset opaco atado a empresa/filtro/colección y los read models de cobertura/expiración proyectan
  hechos en lotes sin rehidratar agregados ni consultar por fila; verificado con paridad real
  memoria/PostgreSQL en `packages/postgres/tests/read-models.test.mjs` y tests de fachada/cursor en
  `packages/core/tests/application/facade-read-models.test.mjs`. La exportación pública se fija con
  tests de API exactos en ambos paquetes.
- **Rendimiento de listados (deuda T10.16)**: PostgreSQL usa un scan por chunks de 250 filas para
  `listGrants` con `status`, `listCoverage` con `status` y `listExpiringGrants`; empuja filtros
  SQL-seguros (`direction`, `sellableId`, `counterpartyId`, `unitId`, `origin`, `sourceDocumentId`,
  `physicalReference` y cursor keyset `recordedAt`/`id`) y evalúa `status`/vigencia con la
  proyección de dominio compartida con memoria, sin duplicar reglas en SQL. `total: true` es opt-in
  y puede rescanear el conjunto en cada página. T10.16 debe medir datasets de 10k/100k/1M,
  capturar `EXPLAIN ANALYZE` de estos listados, empujar los filtros SQL-seguros que sigan siendo
  costo-dominantes y registrar la evidencia antes de afirmar performance de release.
- **Retención de idempotencia**: la clave durable por hecho de origen y las constraints permanentes
  evitan duplicación; la retención TTL de claves de idempotencia no está implementada en esta fase.
- **Readiness final**: este reporte cubre la Fase 3; la Fase 5 y el readiness de release completo quedan
  para T10.10–T10.16. No se declara release ni se publica versión sin revisión y aprobación del dueño.

## Handoff siguiente

T10.16 toma el relevo para la verificación de release readiness: E2E completos de Fase 5,
stress/bench reproducibles de reclamos/resoluciones/ejecuciones/transferencias y consultas
paginadas, rollback/idempotencia/concurrencia, revisión de migraciones `0001`–`0016` y gates
verdes observados antes de declarar listo. Checklist específica de listados: medir 10k/100k/1M,
capturar `EXPLAIN ANALYZE` para `listGrants` con `status`, `listCoverage` con `status` y
`listExpiringGrants`, empujar filtros SQL-seguros (`direction`, `sellableId`, `counterpartyId`,
`unitId`, `origin`, `sourceDocumentId`, `physicalReference` y cursor `recordedAt` ya empujados;
`status`/vigencia siguen en proyección de dominio por chunks hasta medir), revisar el costo de
`total: true` por página y registrar evidencia reproducible. La API pública/read models de T10.15 y
la guía de integración [`integrator.md`](integrator.md) son la base de esa verificación.
