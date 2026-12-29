# Warranty — readiness final de release (T10.16)

Fecha: 2026-12-29 · Rama de trabajo: `feat/warranty-t10-16` · Base: `main` · Spec: DW1–DW12 y
T10.1–T10.16 de [`odd/tasks/warranty.md`](../odd/tasks/warranty.md).

Este documento verifica el readiness de release de Warranty al cierre de T10.16: matriz final de
tasks, mapa E2E de todos los mínimos del plan, cruces de concurrencia/idempotencia/RLS/rollback/
migraciones, harness de benchmark reproducible con captura `EXPLAIN ANALYZE`, límites explícitos y
checklist. **No se publicó ninguna versión, no se declaró release y no se mergeó nada**: la
aprobación, el commit limpio, las corridas finales de benchmark y la actualización de tablero/issue
quedan del lado del dueño/padre. Tampoco se inventan SLO ni presupuestos de producción.

## Estado de tareas (T10.1–T10.16)

| Task                                | Estado                                                                                                                         | Evidencia principal                                                                                                                                                                                                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T10.1 Scaffold                      | Hecho                                                                                                                          | Paquetes `@pazos-dev/warranty-core` y `@pazos-dev/warranty-postgres`, skill local, gates                                                                                                                                                                                                                        |
| T10.2 Fundamentos                   | Hecho                                                                                                                          | IDs opacos, errores, `Quantity`/`Decimal`, `Term` UTC/bisiesto, `CompanyScope`, puertos                                                                                                                                                                                                                         |
| T10.3 Políticas y asignaciones      | Hecho                                                                                                                          | Políticas versionadas, asignaciones, snapshots congelados, CQRS y memoria                                                                                                                                                                                                                                       |
| T10.4 Persistencia multiempresa     | Hecho                                                                                                                          | Migración `0001`–`0004`/RLS forzada, UoW, stores PostgreSQL, reintentos concurrentes                                                                                                                                                                                                                            |
| T10.5 Registro de garantías         | Hecho                                                                                                                          | `0002`–`0004`, alta billing/manual/custom/import, evidencia, idempotencia durable                                                                                                                                                                                                                               |
| T10.6 Activación y vigencia         | Hecho                                                                                                                          | `0005`–`0006`, activación diferida, correcciones, anulación, cobertura derivada                                                                                                                                                                                                                                 |
| T10.7 Consumo de hechos Billing     | Hecho                                                                                                                          | `0007`–`0008`, decoder v1, inbox durable, slices parciales, RLS                                                                                                                                                                                                                                                 |
| T10.8 Outbox y eventos              | Hecho                                                                                                                          | `0009`, outbox transaccional, lease/backoff/requeue, eventos v1 de grants                                                                                                                                                                                                                                       |
| T10.9 Readiness Fase 3              | Hecho                                                                                                                          | E2E PostgreSQL `e2e-grant-readiness.test.mjs`, docs y baseline de benchmark                                                                                                                                                                                                                                     |
| T10.10 Ciclo de reclamos            | Hecho                                                                                                                          | `0010`, siete estados, transiciones, evidencia, autorización externa, PG real                                                                                                                                                                                                                                   |
| T10.11 Resoluciones y reservas      | Hecho                                                                                                                          | `0011`, revisiones inmutables, líneas, reservas por grant y aprobación/rechazo                                                                                                                                                                                                                                  |
| T10.12 Ejecuciones parciales        | Hecho                                                                                                                          | `0012`–`0013`, confirmación parcial, efectos preserve/terminate, revisión tras ejecución                                                                                                                                                                                                                        |
| T10.13 Transferencia por reemplazo  | Hecho                                                                                                                          | `0014`–`0015`, continuidad remaining/restart/manual, sucesores, cadena, provenance                                                                                                                                                                                                                              |
| T10.14 Eventos de reclamo/ejecución | Hecho                                                                                                                          | Eventos v1 atómicos en outbox, contratos host WorkOrder/Billing/Documents, replay/retry                                                                                                                                                                                                                         |
| T10.15 API pública y read models    | Hecho                                                                                                                          | Fachada `Warranty`/`createWarrantyEngine`, DTOs, cursor opaco, SQL sin N+1, paridad memoria/PG                                                                                                                                                                                                                  |
| T10.16 Readiness de release         | Hecho (gates locales y correcciones de revisión; nuevas corridas benchmark pendientes del padre; 1M sin verificar por espacio) | E2E core/PG `release-readiness.test.mjs` + `ttl-idempotency.test.mjs`, `0017` de índices de cursor, harness de 7 escenarios con EXPLAIN/historias hijas/worst-case, reportes previos full 10k/100k, matriz E2E, límites (TTL host-owned y CI bloqueado por billing GitHub) y checklist; sin publicar ni mergear |

## Mapa E2E de mínimos del plan

Los tests nuevos consolidan los flujos de release sin duplicar las suites existentes:

- Core (fachada pública + DTOs + fake en memoria):
  [`packages/core/tests/application/release-readiness.test.mjs`](../packages/core/tests/application/release-readiness.test.mjs)
  con 4 tests nombrados (líneas 155, 395, 577, 1104).
- PostgreSQL real + RLS:
  [`packages/postgres/tests/release-readiness.test.mjs`](../packages/postgres/tests/release-readiness.test.mjs)
  con 4 tests nombrados (líneas 131, 597, 808, 956).
- E2E previo de Fase 3:
  [`packages/postgres/tests/e2e-grant-readiness.test.mjs`](../packages/postgres/tests/e2e-grant-readiness.test.mjs).
- Suites de apoyo: `packages/core/tests/application/{claims,claim-resolutions,claim-executions,claim-replacements,claim-events,grant-lifecycle,grants,warranty-fact-inbox,warranty-fact-decoder,outbox,facade-read-models}.test.mjs`,
  `packages/postgres/tests/{claims,resolutions,executions,replacements,claim-events,grants,lifecycle,inbox,outbox,read-models,repository,constraints,grant-constraints,rls,migrations,ttl-idempotency}.test.mjs`.

| Mínimo E2E del plan                                                                       | Core (archivo:línea/caso)                                                                              | PostgreSQL real (archivo:línea/caso)                                                                                                                                          | Apoyo / notas                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issued` y `received` sobre la misma unidad independientes                                | `release-readiness.test.mjs:577` (`frozen snapshots...`)                                               | `release-readiness.test.mjs:131` (`frozen snapshots...`)                                                                                                                      | `e2e-grant-readiness` política/snapshots; dominio `grant.test.mjs`                                                                                                                       |
| Política desactivada respeta snapshot congelado y no crea snapshots nuevos                | `release-readiness.test.mjs:577`                                                                       | `release-readiness.test.mjs:131`                                                                                                                                              | `policies.test.mjs`, `repository.test.mjs` (inactiva rechaza snapshot)                                                                                                                   |
| Sujeto por cantidad exacta y por unidad física                                            | `release-readiness.test.mjs:155,577`                                                                   | `release-readiness.test.mjs:131`                                                                                                                                              | `grant.test.mjs`, `claims.test.mjs`, `claim-resolutions.test.mjs`                                                                                                                        |
| Entrega parcial, `occurredAt` nulo pendiente, factura y activación                        | `release-readiness.test.mjs:577`                                                                       | `e2e-grant-readiness.test.mjs:396,673` y `lifecycle.test.mjs`                                                                                                                 | `grant-fact-contracts.test.mjs`, `grant-lifecycle.test.mjs`, `warranty-fact-inbox.test.mjs`                                                                                              |
| Alta manual e importación histórica verificada                                            | `release-readiness.test.mjs:577`                                                                       | `e2e-grant-readiness.test.mjs:396`                                                                                                                                            | `grants.test.mjs`, `grant-constraints.test.mjs`                                                                                                                                          |
| Calendario bisiesto/clamp y caducidad durante un reclamo abierto                          | `release-readiness.test.mjs:577`                                                                       | `e2e-grant-readiness.test.mjs:1811` (calendario)                                                                                                                              | `grant-lifecycle.test.mjs`, `claims.test.mjs`; el core prueba apertura vigente + aprobación/ejecución posterior al vencimiento                                                           |
| Apertura fuera de vigencia controlada (autorización externa/motivo/evidencia)             | `release-readiness.test.mjs:395,577`                                                                   | `replacements.test.mjs` (reclamos tardíos autorizados), `claims.test.mjs`                                                                                                     | `claims.test.mjs`, `claim-replacements.test.mjs`                                                                                                                                         |
| Cinco unidades con reparación/reemplazo/reembolso terminate y preserve, parcial y rechazo | `release-readiness.test.mjs:155` (`mixed 5-unit...`)                                                   | `release-readiness.test.mjs:131` (`mixed 5-unit...`)                                                                                                                          | `claim-resolutions.test.mjs`, `claim-executions.test.mjs`, `claim-replacements.test.mjs`                                                                                                 |
| Revisar resolución tras ejecución conservando ejecutadas y reservando sólo pendiente      | `release-readiness.test.mjs:155`                                                                       | `release-readiness.test.mjs:131`                                                                                                                                              | `claim-executions.test.mjs:819` y `executions.test.mjs`                                                                                                                                  |
| Reemplazo a unidad distinta, cadena de sucesores y vencimiento previo a entrega           | `release-readiness.test.mjs:395`                                                                       | `release-readiness.test.mjs:131` (cadena) y `replacements.test.mjs` (unidad/vencimiento)                                                                                      | `claim-replacements.test.mjs`, `domain/coverage/coverage-transfer.test.mjs`                                                                                                              |
| Devolución no crea garantía (outcome `no-grant` guardado en inbox)                        | `release-readiness.test.mjs:577`                                                                       | `e2e-grant-readiness.test.mjs:963` y `inbox.test.mjs:82`                                                                                                                      | `warranty-fact-inbox.test.mjs:175`                                                                                                                                                       |
| Evento duplicado/fuera de orden, conflicto, rollback, replay                              | `release-readiness.test.mjs:1104`                                                                      | `release-readiness.test.mjs:597`                                                                                                                                              | `warranty-fact-inbox.test.mjs`, `inbox.test.mjs`, `outbox.test.mjs`, `claim-events.test.mjs`                                                                                             |
| Pérdida de ack y recuperación por lease/requeue                                           | `outbox.test.mjs` (lease/ack/requeue core)                                                             | `release-readiness.test.mjs:597` (lease vencido + ack viejo falla + requeue)                                                                                                  | `outbox.test.mjs:276,384,469`                                                                                                                                                            |
| Concurrencia entre dos reclamos sobre el mismo grant/cobertura                            | `release-readiness.test.mjs:1104` (store serializa; un ganador y rollback reintentable)                | `release-readiness.test.mjs:808` (concurrencia real; una reserva activa; reintento)                                                                                           | `resolutions.test.mjs:742`, `executions.test.mjs:2066`                                                                                                                                   |
| RLS deny-by-default y pool reutilizado sin fuga de ámbito                                 | memoria aislada por scope (tests core)                                                                 | `release-readiness.test.mjs:956`                                                                                                                                              | `rls.test.mjs:42`, `claims.test.mjs:567`, `inbox.test.mjs:239`, `outbox.test.mjs:1134`                                                                                                   |
| Relación cruzada y FK compuesta rechazadas                                                | `constraints`/dominio de ids                                                                           | `release-readiness.test.mjs:956` (`claims_grant_fk`, `claim_transitions_claim_fk`)                                                                                            | `constraints.test.mjs:58`, `grant-constraints.test.mjs:72`, `claims.test.mjs:731`, `executions.test.mjs:615`, `resolutions.test.mjs:889`, `replacements.test.mjs:428`                    |
| Idempotencia durable por negocio (`sourceFact`)                                           | `release-readiness.test.mjs:1104` (duplicado semántico con otro `messageId` no crea otro grant/evento) | `release-readiness.test.mjs:597` (mismo hecho semántico mantiene grants/outbox) y `ttl-idempotency.test.mjs` (purga SQL de claves vencidas y replay posterior sin duplicados) | `grants.test.mjs:875`, `grant-constraints.test.mjs:72`; **purge/job TTL sigue siendo del host, ver límites; identidad durable post-TTL verificada en PostgreSQL real y paridad memoria** |
| Migraciones up/down/reapply completas                                                     | n/a                                                                                                    | `migrations.test.mjs:789` (0001–0017 down/reapply), `:37` build/idempotencia, `:1142` concurrencia, `:1199/:1434/:1605` casos especiales                                      | La migración `0017` agrega índices de cursor con `down` seguro y se prueba en el up/down completo                                                                                        |

## Cruces de verificación

- **Concurrencia**: memoria serializa `store.run` con cola y rollback por copia; PostgreSQL usa
  bloqueo por grant y versiones optimistas. Cubierto por `core/release-readiness.test.mjs:1104`,
  `postgres/release-readiness.test.mjs:808`, y las carreras reales de
  `claims/resolutions/executions/replacements/outbox/repository` (aprobaciones, revisiones,
  cancelaciones, referencias, lease y claves idempotentes).
- **Idempotencia y rollback**: fingerprints canónicos + replay exacto/conflicto tipado
  (`IDEMPOTENCY_KEY_CONFLICT`); las pruebas nuevas verifican rollback de efectos y outbox, retry de
  la misma clave tras liberar capacidad, y que un fallo de comando no deje grant/inbox/outbox. La
  **retención TTL** de claves (`expires_at` SQL) no tiene purge ni job implementado en Warranty (es
  responsabilidad del host), pero `ttl-idempotency.test.mjs` simula la purga del host borrando por
  SQL claves vencidas y verifica contra PostgreSQL real que la identidad durable por hecho de origen
  (`grants_source_fact_key`), el inbox (`producer/messageId/fingerprint`) y las slices/activaciones
  de factura impiden segundo grant o eventos `grant-registered`/`grant-activated` duplicados,
  rechazan conflictos y siguen aceptando hechos nuevos. La paridad memoria cubre la identidad
  durable por hecho de origen con nueva clave (el adaptador en memoria no tiene tabla TTL).
- **Outbox/inbox**: escritura atómica en la misma UoW, `payloadVersion: 1`, `claim` con
  `FOR UPDATE SKIP LOCKED`, lease/renovación, backoff, `failed` recuperable por `requeue`, replay sin
  reintentos ciegos y sin duplicar eventos. Cubierto en `release-readiness.test.mjs:597` y en
  `outbox.test.mjs`/`claim-events.test.mjs`/`inbox.test.mjs`.
- **RLS y multiempresa**: todas las tablas de dominio tienen `company_id`, RLS `ENABLE` + `FORCE`,
  rol de aplicación sin `BYPASSRLS` ni ownership; sin `app.company_id` lecturas 0 y escrituras
  rechazadas; cursor atado a empresa; pool reutilizado sin fuga. Cubierto por
  `postgres/release-readiness.test.mjs:956`, `rls.test.mjs` y `read-models.test.mjs`.
- **Migraciones**: `0001`–`0017` inmutables, checksum SHA-256, up/down/reapply completo, casos
  legacy 0013/0015 y rechazo de checksum/versión faltante en `migrations.test.mjs`; `0017` sólo crea
  índices de cursor con `COLLATE "C"` y su `down` los elimina sin tocar datos.
- **Sin imports entre motores**: `e2e-grant-readiness.test.mjs:1806` verifica estáticamente que
  Warranty no importa Billing; los contratos WorkOrder/Billing/Documents son del host en
  [`host-adapter.md`](host-adapter.md).

## Benchmarks (T10.16)

Paquete reproducible en [`bench/`](../bench/README.md), sin dependencias nuevas ni cambios de
lockfile. Se amplió de 5 a 7 escenarios:

- `pg-claims-executions`: flujos end-to-end por la fachada pública (`mixed-5-unit`,
  `repair-partial`, `replacement-chain`) con open/startReview/revise/approve/executions parciales/
  refund terminate/replacement, concurrencia, contadores de comandos/ejecuciones/transferencias y
  verificación de invariantes de saldo y topics de outbox.
- `pg-read-models`: fachada pública con `getApplicablePolicies` (cursor+total), casos selectivos
  (`counterpartyId=party-1`) y **worst-case de empresa completa sin counterparty/direction** para
  `listGrants`/`listCoverage` (`status`+`at`+total), status poco frecuente (`terminated`),
  `listExpiringGrants` (`at` obligatorio) en ventana normal con total y ventana estrecha con pocos
  resultados, `listClaims` sin filtros con total y paginación avanzada con cursor desde offset
  profundo para grants y claims (continuidad sin duplicados/huecos), validación de rechazo sin `at`,
  datasets 10k/100k/1M (grants; claims con tope 100k). Las historias hijas deterministas siembran
  activaciones, slices `4+6`, reservas activas/consumidas, ejecuciones `repair`/`refund-terminate`/
  `replacement-transfer`, cancelaciones y grants replacement; los invariantes verifican conteos
  exactos de cada tabla hija (no vacíos). Los casos worst-case usan un tope de 4 muestras por caso y
  concurrencia `min(perfil, 4)` documentado en parámetros; captura `EXPLAIN (ANALYZE, BUFFERS, FORMAT
JSON)` del SQL realmente emitido con RLS activa, incluyendo unfiltered/worst-case, chunk scans,
  carga de reservas hijas, cursor de claims y count con `total`.
- Perfiles `quick/full/stress`, args y reporte Markdown/consola actualizados para los 7 escenarios y
  la sección de planes; datasets configurados en `pg-queries`/`pg-read-models`.

### Evidencia local de smoke (no es el reporte final)

Corrida ejecutada en el worktree de trabajo (sin commit) con cluster descartable local
`fsync=off/full_page_writes=off/synchronous_commit=off` (durabilidad **experimental/no durable**)
sobre la versión previa del harness:

```bash
node engines/warranty/bench/src/main.mjs --profile=quick \
  --scenarios=pg-claims-executions,pg-read-models --datasets=1000 \
  --concurrencies=1,2 --iterations=8 --warmup=2 --runs=1 --no-write
```

Resultado observado: exit 0, 0 errores inesperados/conflictos, 0 fallas de invariantes; 48 flujos
de reclamos en 3 casos (`mixed-5-unit`, `repair-partial`, `replacement-chain`) y 96 llamadas de read
models en 6 specs; concurrencia efectiva 1/2 y workers 1/2 en todos los casos. Este smoke sólo
prueba que el harness corre limpio; **no es evidencia de performance final**.

El harness de `pg-read-models` fue ampliado después con las historias hijas, los casos worst-case
de empresa completa y la paginación profunda descritos arriba; el smoke actualizado
`--scenarios=pg-read-models --datasets=1000 --concurrencies=1,2 --runs=1 --iterations=8 --warmup=2 --no-write`
observó exit 0, 160 llamadas medidas, 14 casos, 0 errores inesperados, 0 conflictos y 0 fallas de
invariantes, con conteos de historias hijas/EXPLAIN representativos verificados. Los reportes
históricos de abajo no cubren esa cobertura ampliada y requieren nueva corrida del padre.

`EXPLAIN ANALYZE` histórico del smoke local con dataset 10k (medido antes/después de `0017` en la
misma máquina; cifras indicativas de plan, no benchmark final; el harness actual captura además
unfiltered/worst-case, chunk scan de status, reservas hijas, ventana estrecha y count de claims):

| Muestra representativa (`pg-read-models`) |                                Antes de `0017` (exec) | Después de `0017` (exec) | Plan observado después                                      |
| ----------------------------------------- | ----------------------------------------------------: | -----------------------: | ----------------------------------------------------------- |
| `coverage-status-chunk-scan`              |               ~16.1 ms (`Bitmap/Seq` + `Sort` de 10k) |                 ~0.33 ms | `Index Scan` con `grants_recorded_cursor_idx` (limit 250)   |
| `expiring-chunk-scan`                     |        ~15.7–17.9 ms (`Seq`/`Bitmap` + `Sort` de 10k) |                 ~0.33 ms | `Index Scan` con `grants_recorded_cursor_idx`               |
| `claims-cursor`                           | ~5.5–6.2 ms (`Sort`/`Hash Join` o `Incremental Sort`) |                 ~0.68 ms | `Index Scan` con `claims_opened_cursor_idx`                 |
| `grants-search-order`                     |                                              ~0.08 ms |                 ~0.08 ms | `grants_counterparty_idx` + `Sort` del subconjunto filtrado |
| `applicable-policies`                     |                                              ~0.15 ms |                 ~0.19 ms | `policies`/`policy_assignments` por PK/unique               |

Acción aplicada: migración forward
[`0017_read_model_cursor_indexes.up.sql`](../packages/postgres/migrations/0017_read_model_cursor_indexes.up.sql)
con `grants_recorded_cursor_idx (company_id, recorded_at, id COLLATE "C")`,
`grants_direction_recorded_cursor_idx (company_id, direction, recorded_at, id COLLATE "C")` y
`claims_opened_cursor_idx (company_id, opened_at, id COLLATE "C")`; `down` elimina sólo esos
índices. El `COLLATE "C"` es necesario para alinear el orden del índice con el `ORDER BY` bytewise;
sin él el planner seguía ordenando el conjunto. Los índices de filtros existentes siguen cubriendo
`counterparty`/`unit`/`sellable`/`direction` y los filtros seguros se mantienen empujados en SQL;
las reglas de `status`/vigencia permanecen en la proyección de dominio por chunks (sin duplicar
reglas en SQL). `total: true` sigue siendo opt-in y puede rescanear por página; el overhead de
escritura de los índices nuevos queda para la medición final.

### Corridas finales que debe ejecutar el padre (commit limpio)

Construir primero los paquetes y correr sobre un commit limpio (semilla 42 por defecto; el reporte
registra commit, entorno, settings y comando):

```bash
pnpm --filter @pazos-dev/warranty-core build
pnpm --filter @pazos-dev/warranty-postgres build

# 1) Full 10k: 7 escenarios, concurrencias 1/8/16/32, 3 repeticiones, seed 42
node engines/warranty/bench/src/main.mjs --profile=full \
  --output=engines/warranty/bench/results/<UTC-date>-<commit>-full.md

# 2) 100k para consultas/read models (1 repetición; 320 llamadas/caso)
node engines/warranty/bench/src/main.mjs --scenarios=pg-queries,pg-read-models \
  --datasets=100000 --concurrencies=1,8,16,32 --runs=1 --warmup=4 --iterations=320 \
  --output=engines/warranty/bench/results/<UTC-date>-<commit>-100k.md

# 3) 1M para consultas/read models si el host lo aguanta (grants 1M; claims tope 100k)
node engines/warranty/bench/src/main.mjs --scenarios=pg-queries,pg-read-models \
  --datasets=1000000 --concurrencies=1,8 --runs=1 --warmup=1 --iterations=32 \
  --output=engines/warranty/bench/results/<UTC-date>-<commit>-1m.md
```

Si la máquina no aguanta 1M, correr igual 10k full y 100k read/query y dejar 1M como "Sin
verificar" en el reporte generado, sin inventar números. Para medir durabilidad real usar
`WARRANTY_BENCH_DATABASE_URL` con un servidor explícito y settings durables; el reporte clasifica
`experimental` vs `production-like` (esto último no es presupuesto de producción). No hay SLO.

### Resultados finales observados (commit limpio `569a645`, harness previo)

> Estos reportes corresponden a la versión previa del harness de `pg-read-models` (sin historias
> hijas ni casos worst-case de empresa completa/paginación profunda). Se conservan como evidencia
> histórica, pero **no cubren la cobertura ampliada**; el padre debe regenerar los reportes sobre un
> commit limpio con el harness actual y actualizar esta sección con los números observados.

| Corrida                                   | Reporte generado                                                                                                  | Estado y resultado observado                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Full 10k (7 escenarios, c=1/8/16/32, r=3) | [`bench/results/2026-12-29-569a645-full.md`](../bench/results/2026-12-29-569a645-full.md)                         | Hecho con harness previo. 3 repeticiones, 0 errores inesperados e invariantes OK en los 7 escenarios. Medianas: `pg-register-grants` 484.9 ops/s (p50 16.3/p95 48.1/p99 70.7 ms, 0 esperados); `pg-activate-grants` 86.7 ops/s (76.6/313.5/434.3 ms); `pg-claims-executions` 21.0 ops/s (288.4/1051.2/1089.8 ms); `pg-queries` 443.5 ops/s (14.0/63.4/92.4 ms); `pg-read-models` 256.1 ops/s (26.4/96.4/113.5 ms); `pg-inbox-consume` 516.5 ops/s (11.1/70.5/93.6 ms, 512 conflictos esperados); `pg-outbox-protocol` 312.6 ops/s (18.7/72.3/84.8 ms). |
| 100k query/read (c=1/8/16/32, r=1)        | [`bench/results/2026-12-29-569a645-100k.md`](../bench/results/2026-12-29-569a645-100k.md)                         | Hecho con harness previo. 0 errores inesperados. `pg-queries`: 86.0 ops/s, p50 35.1/p95 488.5/p99 692.2 ms, 6400 muestras; `pg-read-models`: 242.5 ops/s, p50 30.6/p95 111.4/p99 142.8 ms, 6 specs de cursor/read models con `EXPLAIN ANALYZE` (planes usan `grants_recorded_cursor_idx`/`claims_opened_cursor_idx` y `grants_counterparty_idx`).                                                                                                                                                                                                      |
| 1M query/read (c=1/8, r=1)                | [`bench/results/2026-12-29-569a645-1m-sin-verificar.md`](../bench/results/2026-12-29-569a645-1m-sin-verificar.md) | **Sin verificar**. Dos intentos fallaron al sembrar `pg-read-models` con PostgreSQL `53100` `No space left on device` en `/tmp` (tmpfs 5.7G, ~3.6G libres); no se reportan cifras 1M. El harness soporta el dataset si el host/servidor tiene espacio suficiente.                                                                                                                                                                                                                                                                                      |

### Resultados pendientes de nueva corrida (commit limpio posterior, harness ampliado)

Placeholders para que el padre complete tras correr los comandos de arriba sobre el commit limpio:

| Corrida                                            | Reporte esperado                             | Estado                                                                                                                                                                                                                         |
| -------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Full 10k ampliado (7 escenarios, c=1/8/16/32, r=3) | `bench/results/<fecha-utc>-<commit>-full.md` | **Pendiente de ejecutar por el padre**. Debe incluir 14 casos de `pg-read-models` (6 selectivos + 8 worst-case/paginación profunda), historias hijas verificadas por invariante, `EXPLAIN` representativos y 0 errores/fallas. |
| 100k query/read ampliado (c=1/8/16/32, r=1)        | `bench/results/<fecha-utc>-<commit>-100k.md` | **Pendiente de ejecutar por el padre**. Completar métricas p50/p95/p99, ops/s, contadores (`total`, `items`, `pages`) y planes de los casos worst-case acotados.                                                               |
| 1M query/read ampliado (c=1/8, r=1)                | `bench/results/<fecha-utc>-<commit>-1m.md`   | **Pendiente de ejecutar por el padre** si el host tiene espacio; si no, declarar **Sin verificar** sin inventar números.                                                                                                       |

Los reportes históricos `bench/results/2026-12-25-b46e6d0*.md` corresponden al baseline de Fase 3
(5 escenarios, sin reclamos/read models/EXPLAIN) y se conservan sólo como historia; no se presentan
como resultados de T10.16.

## Límites y deuda final

- **Integraciones reales son del host**: Warranty no importa ni invoca Billing, WorkOrder,
  Documents, Inventory ni otro motor; no hay broker, worker de entrega ni consumidor real en el
  monorepo. Los contratos/traducciones están en [`host-adapter.md`](host-adapter.md) y las suites
  prueban la fachada, eventos, inbox/outbox y fixtures locales; no se declara integración real.
- **Retención TTL de idempotencia**: las claves tienen expiración SQL (`expires_at`), pero el
  purge/job de retención sigue siendo responsabilidad del host y **no está implementado en
  Warranty**. La identidad durable post-TTL sí está verificada en PostgreSQL real
  (`packages/postgres/tests/ttl-idempotency.test.mjs`): tras marcar/borrar por SQL claves vencidas,
  el replay del mismo hecho comercial (inbox/factura/manual con `sourceFact`) no crea segundo grant
  ni eventos `grant-registered`/`grant-activated`, rechaza conflictos con
  `IDEMPOTENCY_KEY_CONFLICT` y permite hechos nuevos; la paridad memoria cubre la identidad durable
  por hecho de origen con nueva clave porque el adaptador en memoria no tiene tabla TTL.
- **Rendimiento de read models (deuda medida)**: filtros SQL-seguros empujados; las reglas de
  `status`/vigencia siguen en la proyección de dominio por chunks de 250 (no duplicadas en SQL);
  `total: true` es opt-in y puede rescanear por página; los índices de cursor `0017` aceleran orden y
  scans keyset; el harness ampliado mide casos worst-case de empresa completa (status/coverage/
  expiring sin counterparty, ventana normal y estrecha, `total: true`, status poco frecuente),
  paginación profunda y proyección con historias hijas no vacías, con tope documentado de 4 muestras
  y concurrencia `min(perfil, 4)` en esos casos para mantener corridas razonables. Las cifras finales
  previas 10k/100k corresponden al harness anterior (1M **Sin verificar** por espacio temporal del
  host); las nuevas cifras quedan pendientes de la corrida del padre sobre commit limpio. El
  overhead de escritura de `0017` no se aisló como benchmark dedicado y los datasets de claims en el
  bench están acotados a 100k.
- **Durabilidad y entorno**: el clúster descartable del bench es `experimental` (no durable:
  `fsync=off`, `synchronous_commit=off`, `full_page_writes=off`). Con servidor explícito el reporte
  muestra los settings efectivos; no se define SLO ni presupuesto de producción.
- **Alcance no cubierto**: sin HTTP/auth/RBAC/ACL, sin scheduler de vencimientos, sin eventos de
  vencimiento derivado, sin re-ejecución ciega de acciones físicas/monetarias, sin almacenamiento de
  binarios/OCR. Todo eso es responsabilidad del host/Documents/WorkOrder/Billing/Inventory.
- **Estado de CI remoto (evidencia observada, sin cambios de workflow)**: el check run de GitHub
  Actions para el commit `1210e69` falló en ~8 s sin pasos de runner y con la anotación
  "The job was not started because recent account payments have failed or your spending limit needs
  to be increased. Please check the 'Billing & plans' section in your settings". No es un fallo de
  código ni de tests: CI no puede quedar verde hasta que el dueño resuelva el estado de facturación/
  límite de gasto de la cuenta de GitHub. No se modificó ningún workflow.
- **Estado de entrega**: cambios en rama `feat/warranty-t10-16` (PR pendiente de revisión/orden de
  merge del dueño); no se publicó ninguna versión y no se declaró release. Los reportes finales de
  benchmark están enlazados arriba; tablero/issue actualizados al cierre de la task.

## Gates observados (worktree local)

| Gate                        | Comando                                                                                                                                                 | Resultado observado                                                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core build                  | `pnpm --filter @pazos-dev/warranty-core run build`                                                                                                      | exit 0                                                                                                                                                     |
| Core typecheck              | `pnpm --filter @pazos-dev/warranty-core run typecheck`                                                                                                  | exit 0                                                                                                                                                     |
| Core tests                  | `pnpm --filter @pazos-dev/warranty-core run test`                                                                                                       | exit 0 · **213/213** tests (incluye 4 nuevos de `release-readiness.test.mjs`)                                                                              |
| Postgres build              | `pnpm --filter @pazos-dev/warranty-postgres run build`                                                                                                  | exit 0                                                                                                                                                     |
| Postgres typecheck          | `pnpm --filter @pazos-dev/warranty-postgres run typecheck`                                                                                              | exit 0                                                                                                                                                     |
| Postgres tests reales       | `pnpm --filter @pazos-dev/warranty-postgres run test`                                                                                                   | exit 0 · **115/115** tests reales (incluye 4 de `release-readiness.test.mjs`, 3 de `ttl-idempotency.test.mjs` y migraciones `0001`–`0017` up/down/reapply) |
| Prettier archivos cambiados | `pnpm exec prettier --write <mjs cambiados de engines/warranty>`                                                                                        | exit 0; `format:check` posterior verde                                                                                                                     |
| Lint raíz                   | `pnpm lint`                                                                                                                                             | exit 0 (sólo avisos advisory preexistentes/nuevos de `max-lines`; sin errores)                                                                             |
| Format raíz                 | `pnpm format:check`                                                                                                                                     | exit 0 · "All matched files use Prettier code style!"                                                                                                      |
| Smoke bench nuevo           | `node engines/warranty/bench/src/main.mjs --scenarios=pg-read-models --datasets=1000 --concurrencies=1,2 --runs=1 --iterations=8 --warmup=2 --no-write` | exit 0 · 0 errores inesperados, 0 fallas de invariantes; casos worst-case acotados a 4 muestras y concurrencia `min(perfil,4)`                             |
| `EXPLAIN` smoke 10k         | `pg-read-models` sobre cluster temporal                                                                                                                 | capturado histórico; el harness actual agrega unfiltered/worst-case, chunk scan de status, reservas hijas, ventana estrecha y count de claims              |

Notas: `pnpm lint` reporta avisos advisory de `max-lines` en archivos históricos y en los nuevos
tests/harness (mismo patrón del repo; no son errores). El gate raíz completo del padre se registra en
el Log L67 de `odd/tasks/warranty.md`; los benchmarks finales 10k/100k se corrieron sobre el commit
limpio `569a645` y 1M quedó explicitado como Sin verificar por espacio temporal del host.

## Checklist de release

- [x] Mínimos E2E del plan cubiertos por tests reales (mapa arriba) y sin duplicar suites completas.
- [x] Core memory E2E de release (`release-readiness.test.mjs`) verde en la suite core.
- [x] PostgreSQL E2E de release (`release-readiness.test.mjs`) verde contra PostgreSQL real/RLS.
- [x] Concurrencia, idempotencia durable, rollback, inbox/outbox, ack loss/requeue, RLS deny-default,
      pool reutilizado y FK compuestas/empresa verificados con evidencia observada.
- [x] Idempotencia durable post-TTL verificada en PostgreSQL real (`ttl-idempotency.test.mjs`) tras
      borrar claves vencidas por SQL: sin grants/eventos duplicados, conflictos tipados y hechos
      nuevos operativos; paridad memoria de identidad durable por hecho de origen.
- [x] Migraciones `0001`–`0017` up/down/reapply y `down` seguro de `0017` verificados.
- [x] Bench harness de 7 escenarios con seed 42, perfiles, `EXPLAIN ANALYZE`, captura y comandos
      reproducibles; smoke sin errores ni invariantes rotas.
- [x] Gates locales core/postgres build+typecheck+test, prettier, lint y format:check verdes.
- [x] Corridas finales previas de benchmark 10k full y 100k sobre commit limpio con reportes
      generados (harness previo); 1M declarado **Sin verificar** por falta de espacio temporal (sin
      números inventados).
- [ ] Nuevas corridas finales del harness ampliado (10k full, 100k y 1M si el host lo permite) sobre
      commit limpio: **pendientes del padre**; reemplazar los placeholders con los números/reportes
      observados sin editar cifras a mano.
- [ ] CI remoto verde: **bloqueado por facturación/límite de gasto de la cuenta de GitHub**
      (anotación de check run de `1210e69`: job no iniciado, sin pasos de runner); no es fallo de
      código/tests y requiere acción del dueño. Sin cambios de workflow.
- [ ] Revisión/aprobación del dueño, merge y publicación de paquetes **no realizados**; no se publica
      versión ni se declara release sin esa aprobación.
- [ ] Tablero/issue del ERP modular: actualizados al cierre de la task por el padre; espera revisión/merge del dueño.

## Handoff al padre

1. Revisar el diff de `engines/warranty/**` (tests core/PG, harness bench, migración `0017`, docs y
   READMEs); no hay cambios fuera de `engines/warranty/**`.
2. Correr en commit limpio los comandos de benchmark de la sección correspondiente y conservar los
   reportes generados; completar la tabla de resultados y actualizar el estado del tablero/issue.
3. Mantener como límites explícitos: integraciones reales host-owned, retención TTL sin purge,
   overhead/deuda de read models medida pero no optimizada más allá de `0017`, durabilidad
   experimental por defecto y ausencia de SLO/publicación/merge hasta aprobación.
