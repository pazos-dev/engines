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

| Task                                | Estado                                                                                                                                                                                                  | Evidencia principal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T10.1 Scaffold                      | Hecho                                                                                                                                                                                                   | Paquetes `@pazos-dev/warranty-core` y `@pazos-dev/warranty-postgres`, skill local, gates                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| T10.2 Fundamentos                   | Hecho                                                                                                                                                                                                   | IDs opacos, errores, `Quantity`/`Decimal`, `Term` UTC/bisiesto, `CompanyScope`, puertos                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| T10.3 Políticas y asignaciones      | Hecho                                                                                                                                                                                                   | Políticas versionadas, asignaciones, snapshots congelados, CQRS y memoria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| T10.4 Persistencia multiempresa     | Hecho                                                                                                                                                                                                   | Migración `0001`–`0004`/RLS forzada, UoW, stores PostgreSQL, reintentos concurrentes                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| T10.5 Registro de garantías         | Hecho                                                                                                                                                                                                   | `0002`–`0004`, alta billing/manual/custom/import, evidencia, idempotencia durable                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| T10.6 Activación y vigencia         | Hecho                                                                                                                                                                                                   | `0005`–`0006`, activación diferida, correcciones, anulación, cobertura derivada                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| T10.7 Consumo de hechos Billing     | Hecho                                                                                                                                                                                                   | `0007`–`0008`, decoder v1, inbox durable, slices parciales, RLS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| T10.8 Outbox y eventos              | Hecho                                                                                                                                                                                                   | `0009`, outbox transaccional, lease/backoff/requeue, eventos v1 de grants                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| T10.9 Readiness Fase 3              | Hecho                                                                                                                                                                                                   | E2E PostgreSQL `e2e-grant-readiness.test.mjs`, docs y baseline de benchmark                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| T10.10 Ciclo de reclamos            | Hecho                                                                                                                                                                                                   | `0010`, siete estados, transiciones, evidencia, autorización externa, PG real                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| T10.11 Resoluciones y reservas      | Hecho                                                                                                                                                                                                   | `0011`, revisiones inmutables, líneas, reservas por grant y aprobación/rechazo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| T10.12 Ejecuciones parciales        | Hecho                                                                                                                                                                                                   | `0012`–`0013`, confirmación parcial, efectos preserve/terminate, revisión tras ejecución                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| T10.13 Transferencia por reemplazo  | Hecho                                                                                                                                                                                                   | `0014`–`0015`, continuidad remaining/restart/manual, sucesores, cadena, provenance                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T10.14 Eventos de reclamo/ejecución | Hecho                                                                                                                                                                                                   | Eventos v1 atómicos en outbox, contratos host WorkOrder/Billing/Documents, replay/retry                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| T10.15 API pública y read models    | Hecho                                                                                                                                                                                                   | Fachada `Warranty`/`createWarrantyEngine`, DTOs, cursor opaco, SQL sin N+1, paridad memoria/PG                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| T10.16 Readiness de release         | Hecho (gates locales y benchmarks finales optimizados observados; prioridad del dueño de consistencia de lecturas concurrentes resuelta; 1M sin verificar por espacio; CI bloqueado por billing GitHub) | E2E core/PG `release-readiness.test.mjs` + `ttl-idempotency.test.mjs`, snapshot de lectura `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;` y pruebas reales `read-consistency.test.mjs`, `0017` de índices de cursor, harness de 7 escenarios con EXPLAIN/historias hijas/worst-case y pushdown SQL de estado, reportes finales full 10k y 100k del commit `d513aee`, paridad PG/memoria `read-model-pushdown.test.mjs`, matriz E2E, límites (TTL host-owned verificado post-purga y CI bloqueado por billing GitHub) y checklist; sin publicar ni mergear |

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
  `packages/postgres/tests/{claims,resolutions,executions,replacements,claim-events,grants,lifecycle,inbox,outbox,read-models,read-consistency,repository,constraints,grant-constraints,rls,migrations,ttl-idempotency}.test.mjs`.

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

- **Concurrencia**: memoria serializa `store.run`/`withReadSnapshot` con cola y rollback por copia;
  PostgreSQL usa bloqueo por grant, versiones optimistas y una instantánea de lectura
  `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;` para lecturas multi-dataset. Cubierto por
  `core/release-readiness.test.mjs:1104`, `postgres/release-readiness.test.mjs:808`, las carreras
  reales de `claims/resolutions/executions/replacements/outbox/repository` y la prioridad de
  consistencia de lecturas concurrentes de abajo (aprobaciones, revisiones, cancelaciones,
  referencias, lease y claves idempotentes).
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

## Prioridad del dueño: Consistencia de lecturas concurrentes (resuelta)

La revisión de merge de la PR #111 marcó como obligatorio resolver la consistencia de lecturas
concurrentes antes de mergear. Queda resuelta en implementación, documentación y pruebas reales:

- **Implementación**: `PgSession.readSnapshot` abre exactamente
  `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;` (sin parámetros), fija `app.company_id` con
  `set_config(..., true)` transaccional, ejecuta el trabajo, hace `commit`/`rollback` y libera o
  descarta la conexión como la transacción de escritura. Las escrituras (`store.run`/comandos)
  conservan su `BEGIN` por defecto (READ COMMITTED) sin cambios.
- **Superficies cubiertas**: la fachada pública (`Warranty`) envuelve todas las lecturas
  históricas y paginadas con `store.withReadSnapshot`; `PolicyQueries`/`GrantQueries`/
  `ClaimQueries` y `ReadModelQueries` también usan la instantánea (con fallback `run` para fakes de
  compatibilidad sin el método); el adaptador PostgreSQL aplica `session.readSnapshot` en todos los
  read models (`listPolicies`, `getApplicablePolicies`, `listGrants`, `listCoverage`,
  `listExpiringGrants`, `listClaims`); el adaptador en memoria implementa `withReadSnapshot` como
  operación serializada transparente.
- **Anidamiento y errores tipados**: una instantánea de lectura dentro de otra del mismo ámbito se
  une a la exterior (sin nueva transacción); las lecturas anidadas de fachada/read models también.
  Leer con snapshot dentro de una transacción de escritura falla con `WarrantyPostgresError`
  `ReadSnapshotConflictError` (no se une en silencio a READ COMMITTED); escribir (`run`/comando)
  dentro de una instantánea de solo lectura falla con `WriteInReadSnapshotError`. Se preservan
  `WarrantyCompanyScopeMismatchError`, el rechazo de transacción cerrada y la higiene de pool/RLS.
- **Evidencia real PostgreSQL**: `packages/postgres/tests/read-consistency.test.mjs` (4 tests)
  verifica el SQL exacto y `show transaction_isolation`/`transaction_read_only` (repeatable
  read/on para lectura; read committed/off para escritura), estabilidad entre commits concurrentes
  de grants/correcciones/ejecuciones/reclamos con lecturas anidadas unidas, conflictos tipados,
  liberación sin fuga de ámbito y RLS por empresa, y una regresión de concurrencia de fachada con
  cursor, `getCoverage`/`listCoverage`/`listGrants`/historial de reclamo y escritores que no quedan
  bloqueados. `packages/core/tests/application/read-consistency.test.mjs` (3 tests) cubre el uso de
  `withReadSnapshot` por todas las lecturas de la fachada, el fallback de compatibilidad y la
  serialización en memoria. La documentación quedó en el README del motor, `docs/integrator.md`,
  `packages/core/README.md` y `packages/postgres/README.md` (sección "Consistencia de lecturas
  concurrentes").
- **Criterio de cierre**: este punto ya no bloquea el cierre de la implementación. Las mediciones
  de producción y optimizaciones futuras listadas abajo siguen siendo recomendaciones pendientes,
  explícitamente **no bloqueantes** para este cambio.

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
  se ejecutan como **sustitutos acotados** de la concurrencia del perfil: concurrencia efectiva
  `min(concurrencia_perfil, maxCalls=4)` (máximo 4), nunca la concurrencia nominal; el nombre del
  caso distingue `profile-N/effective-M`, los parámetros declaran `concurrency`, `profileConcurrency`
  (cuando se acota), `maxCalls`, `calls`, `warmupCalls` y `sampleMode: "capped-worst-case"`, y el
  warmup también se acota a `min(muestras, max(configurado, concurrencia_efectiva))`. Captura
  `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` del SQL realmente emitido con RLS activa, incluyendo
  unfiltered/worst-case, SQL pushdown de estado (`grants-status-sql-pushdown`,
  `coverage-status-sql-pushdown`, `expiring-window-sql-pushdown`, `expiring-narrow-sql-pushdown`),
  carga de reservas hijas, cursor de claims y count con `total`.
- Perfiles `quick/full/stress`, args y reporte Markdown/consola actualizados para los 7 escenarios y
  la sección de planes; datasets configurados en `pg-queries`/`pg-read-models`.

### Evidencia local de smoke (no es el reporte final)

Corrida ejecutada durante el desarrollo (worktree previo al commit) con cluster descartable local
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
unfiltered/worst-case, SQL pushdown de status/expiring, reservas hijas, ventana estrecha y count de
claims):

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
`counterparty`/`unit`/`sellable`/`direction` y los filtros seguros se mantienen empujados en SQL.
La revisión posterior del dueño reemplazó el scan por chunks de `status`/vigencia por el pushdown
SQL descrito abajo (con tests de paridad) y no agregó una migración `0018`: los índices existentes
más los de `0017` alcanzan. El overhead de escritura de los índices nuevos queda para la medición
final.

### Optimización de read models (evidencia de desarrollo; resultado final en tablas de abajo)

El dueño reportó el peor caso 100k de empresa completa (`listGrants`/`listCoverage` con
`status+at+total` y `listExpiringGrants` ventana normal+total) en ~24 s p50 por consultas en chunks
de 250 con carga multi-query de hechos por chunk. La solución incluida en el commit `d513aee` sin
dependencias ni infraestructura nueva:

- `packages/postgres/src/read-model-grant-state.ts` empuja a PostgreSQL el estado/vigencia derivado
  (eventos de activación/corrección, slices de factura, reemplazos con `effectiveAt`, cancelaciones,
  ejecuciones `terminate`/`transfer` y saldo efectivo) con las mismas reglas de
  `resolveProjectedCoverageState`/`deriveBaseState`; la consulta devuelve en un solo statement el
  `total` opcional (cuando `total: true`) y los IDs ordenados de la página keyset con cursor, y luego
  carga sólo las filas de la página y sus hechos para proyectar DTOs con la proyección de dominio.
- Se eliminaron el re-fetch redundante de grants y la carga de evidencia innecesaria para
  `listCoverage`; las consultas de hechos de una página usan arreglos (`= any($1)`), se analizan
  también `grant_date_corrections`/`grant_cancellations`/`grant_evidence` en el bench y el warmup de
  casos acotados ahora se limita a `min(muestras, max(configurado, concurrencia_efectiva))`.
- Paridad memoria/PostgreSQL: nuevo `packages/postgres/tests/read-model-pushdown.test.mjs` (2 tests)
  barre los 6 estados en múltiples instantes contra la memoria (fuente de las reglas) y cubre
  correcciones de fechas, slices quantity/unit, ejecuciones/terminaciones/reemplazos, cancelaciones,
  reservas activas/consumidas/liberadas, históricos `expired`/`annulled`, clamp de término
  día/mes/año bisiesto y reemplazo con `effectiveAt` diferido, además de búsqueda combinada y
  cursor. La suite existente de proyección y paridad sigue verde.
- Migración `0018`: no se agregó porque el pushdown usa los índices existentes (incluidos los de
  `0017`); no se editó `0017` ni anteriores.
- Garantía de contrato: `CursorPage` mantiene `items`, `nextCursor` y `total` exactos; `total: true`
  cuenta todos los matches sin cursor y la página aplica el cursor keyset, ambos con la misma
  condición de estado/vigencia pushdown.

Medición observada durante el desarrollo en worktree (cluster descartable `experimental`, seed 42, antes del commit; **no
reemplaza** la corrida final limpia del padre). Comandos exactos, ambos exit 0, 0 errores
inesperados/conflictos y 0 fallas de invariantes:

```bash
node engines/warranty/bench/src/main.mjs --scenarios=pg-read-models \
  --datasets=10000 --concurrencies=1 --runs=1 --warmup=4 --iterations=128 --no-write
node engines/warranty/bench/src/main.mjs --scenarios=pg-read-models \
  --datasets=100000 --concurrencies=1 --runs=1 --warmup=4 --iterations=128 --no-write
```

| Caso `pg-read-models` (empresa completa salvo aclaración) |           100k antes (head `3c92fe9`/reporte `81b2ce7` c=1) |                                                                     100k después c=1 (worktree) | 10k después c=1 (worktree) |
| --------------------------------------------------------- | ----------------------------------------------------------: | ----------------------------------------------------------------------------------------------: | -------------------------: |
| `listGrants` status activo + total (p50)                  | ~23.8 s (perfil local base: 76.3 s primera llamada en frío) |                                                                          **1.23 s** (1229.5 ms) |               **104.8 ms** |
| `listCoverage` status activo + total (p50)                |                         ~24.7 s (perfil local base: 24.9 s) |                                                                          **1.21 s** (1210.8 ms) |               **108.2 ms** |
| `listExpiringGrants` ventana normal + total (p50)         |                         ~24.5 s (perfil local base: 29.8 s) |                                                                          **1.24 s** (1243.4 ms) |               **110.8 ms** |
| `listExpiringGrants` ventana estrecha sin total (p50)     |                       ~837.6 ms (perfil local base: 1.01 s) |                                                                         **698.0 ms** (20 ítems) |                **88.7 ms** |
| `listCoverage` status terminado sin total (p50)           |                                                   ~100.4 ms | **936.7 ms** (ahora calcula estado completo en SQL; antes cortaba al primer chunk con matching) |                **95.2 ms** |
| `listClaims` sin filtros + total (p50)                    |                                                    ~37.0 ms |                                                                                     **38.7 ms** |                 **7.6 ms** |
| cursor profundo `listGrants` (40 páginas/4000 ítems)      |                                                   ~187.4 ms |                                                                                    **198.9 ms** |               **107.1 ms** |
| cursor profundo `listClaims` (40 páginas/4000 ítems)      |                                                   ~125.0 ms |                                                                                    **122.7 ms** |                **99.4 ms** |

`EXPLAIN ANALYZE` del worktree a 100k: `grants-status-sql-pushdown` ~1.20 s exec,
`coverage-status-sql-pushdown` ~1.15 s, `expiring-window-sql-pushdown` ~1.16 s,
`expiring-narrow-sql-pushdown` ~0.93 s, con `Result` sobre el CTE `resolved` y RLS activa. Antes,
el perfil local de base a 100k ejecutaba ~3204–3604 statements por llamada (40 chunks × ~8–9
queries) y ~24–30 s por llamada; ahora son ~3–11 statements por llamada. La ventana estrecha y el
cursor profundo se midieron para controlar regresiones; el único trade-off observado es el status
raro sin `total` (`terminated`) que pasó de ~100 ms a ~937 ms a 100k porque ahora evalúa el estado
completo en SQL en vez de cortar al primer chunk, pero el peor caso de un status vacío mejora de
~24 s a ~1 s. **1M sigue Sin verificar** (espacio temporal del host); no se inventan cifras 1M.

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

# 3) 1M para consultas/read models con TMPDIR en un disco con espacio (grants 1M; claims tope 100k)
#    TMPDIR=/ruta/con/espacio node engines/warranty/bench/src/main.mjs \
node engines/warranty/bench/src/main.mjs --scenarios=pg-queries,pg-read-models \
  --datasets=1000000 --concurrencies=1,8 --runs=1 --warmup=1 --iterations=32 \
  --output=engines/warranty/bench/results/<UTC-date>-<commit>-1m.md
```

Si la máquina no aguanta 1M, correr igual 10k full y 100k read/query y dejar 1M como "Sin
verificar" en el reporte generado, sin inventar números. Para medir durabilidad real usar
`WARRANTY_BENCH_DATABASE_URL` con un servidor explícito y settings durables; el reporte clasifica
`experimental` vs `production-like` (esto último no es presupuesto de producción). No hay SLO.

Recomendación de runtime tras la optimización (el warmup acotado ya no multiplica por la
concurrencia nominal del perfil en los worst-case): el full 10k completo ronda unos pocos minutos y
el 100k con `--concurrencies=1,8,16,32` queda en el orden de minutos (antes el warmup de los casos
worst-case dominaba ~2243 s). Para una verificación enfocada de read models 100k a c=1 como la
reportada arriba (≈100 s totales, incluye siembra) usar:

```bash
node engines/warranty/bench/src/main.mjs --scenarios=pg-read-models \
  --datasets=100000 --concurrencies=1 --runs=1 --warmup=4 --iterations=128 --no-write
```

Si el host es lento y se necesita acotar aún más la corrida final 100k, bajar `--concurrencies` a
`1,8` y/o `--iterations` a `128` (documentando en el reporte que son muestras acotadas); no reducir
la semilla ni ocultar casos/errores. Los casos worst-case siguen acotados a `maxCalls=4`.

### Resultados finales observados (commit limpio `d513aee`, optimización pushdown incluida)

| Corrida                                            | Reporte generado                                                                                                  | Estado y resultado observado                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full 10k ampliado (7 escenarios, c=1/8/16/32, r=3) | [`bench/results/2026-12-29-d513aee-full.md`](../bench/results/2026-12-29-d513aee-full.md)                         | Hecho sobre commit limpio, 0 errores inesperados e invariantes OK en los 7 escenarios. Medianas: `pg-register-grants` 470.8 ops/s (p50 17.7/p95 54.4/p99 77.0 ms); `pg-activate-grants` 81.8 (81.1/338.1/473.5 ms); `pg-claims-executions` 17.6 (372.5/1339.4/1397.4 ms); `pg-queries` 385.1 (16.8/82.8/116.5 ms); `pg-read-models` 98.7 (50.8/224.0/321.9 ms, warmup 12.4 s/medido 32.4 s); `pg-inbox-consume` 428.5 (14.0/81.0/107.0 ms, 512 conflictos esperados); `pg-outbox-protocol` 228.6 (29.4/99.7/128.5 ms).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 100k query/read ampliado (c=1/8/16/32, r=1)        | [`bench/results/2026-12-29-d513aee-100k.md`](../bench/results/2026-12-29-d513aee-100k.md)                         | Hecho sobre commit limpio, 0 errores inesperados. `pg-queries`: 75.2 ops/s, p50 44.1/p95 609.8/p99 776.4 ms. `pg-read-models`: agregado 68.9 ops/s, p50 45.0/p95 209.3/p99 1085.0 ms (warmup 61.5 s/medido 113.3 s). Casos worst-case c=1: `listGrants` empresa completa status+total p50 1.30 s; `listCoverage` status+total 1.37 s; `listExpiringGrants` ventana normal+total 1.37 s; ventana estrecha 1.08 s (20 ítems); `listCoverage` terminated 1.19 s (20 ítems); `listClaims` all+total 38.0 ms; cursor profundo `listGrants` 195.0 ms y `listClaims` 126.5 ms (40 páginas/4000 ítems sin duplicados/huecos). Con perfil c=8/16/32 los casos acotados se ejecutan como sustituto `effective-4` (4 muestras/warmup 4): peores p50 ~1.4–2.0 s (c=8), ~1.4–2.1 s (c=16), ~2.4–2.9 s (c=32); **no** son mediciones reales a esas concurrencias. `EXPLAIN ANALYZE` capturado para unfiltered/filtered, SQL pushdown de status/expiring, cursor de claims, reservas hijas, ventana estrecha y count con total. |
| 1M query/read ampliado (c=1/8, r=1)                | [`bench/results/2026-12-29-569a645-1m-sin-verificar.md`](../bench/results/2026-12-29-569a645-1m-sin-verificar.md) | **Sin verificar**. Los intentos sobre `569a645` fallaron al sembrar `pg-read-models` con PostgreSQL `53100` `No space left on device` en `/tmp` (tmpfs 5.7G, ~3.6G libres); no se reintentó sobre `d513aee` por la misma limitación de espacio y no se reportan cifras 1M. El harness soporta el dataset si el host/servidor tiene espacio suficiente.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Los reportes `2026-12-25-b46e6d0*.md` (Fase 3), `2026-12-29-569a645-*.md` (harness previo) y
`2026-12-29-81b2ce7-*.md` (pre-optimización de read models) se conservan como evidencia histórica;
los reportes finales de release son `2026-12-29-d513aee-{full,100k}.md`.

## Recomendaciones pendientes de producción (no bloquean el cierre de implementación)

Los siguientes puntos quedan fuera del alcance de este cambio y documentados como recomendaciones
pendientes; **ninguno bloquea el cierre de la implementación de consistencia de lecturas
concurrentes**:

- **Benchmarks durables**: repetir las corridas con `fsync=on`, `synchronous_commit=on` y
  `full_page_writes=on` (o servidor explícito de producción) para medir durabilidad real; el
  clúster descartable actual es experimental/no durable.
- **Escala 1M**: completar la medición con dataset de 1M cuando el host/servidor tenga espacio y
  recursos suficientes (hoy quedó **Sin verificar** por falta de espacio temporal).
- **Métricas de producción**: medir multiempresa, concurrencia real de lectura/escritura y consumo
  de CPU/RAM/disco; no inventar SLO ni presupuestos sin esas mediciones.
- **Optimización de estados raros**: revisar únicamente si la medición real lo justifica el caso de
  `status` poco frecuente sin `total` (p. ej. `terminated`), hoy con trade-off conocido frente al
  peor caso vacío.
- **Read model especializado**: evaluarlo sólo si las mediciones demuestran que el read model
  actual no alcanza; no agregarlo especulativamente.
- **Límites explícitos vigentes**: integraciones reales host-owned, retención TTL sin purge,
  overhead de escritura de índices `0017` sin benchmark aislado y datos de claims del bench
  acotados a 100k. CI remoto sigue **bloqueado por billing/límite de gasto de GitHub** (sin
  cambios de workflow) y no se publicó versión, no se declaró release ni se mergeó nada.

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
- **Rendimiento de read models (optimizado en revisión del dueño)**: filtros SQL-seguros empujados y
  estado/vigencia (`status`, ventana de expiración) empujados a PostgreSQL con las reglas equivalentes
  a la proyección de dominio y paridad cubierta por `read-model-pushdown.test.mjs`; el `total`
  opcional y la página keyset se resuelven en el mismo SQL (el conteo no carga hechos de todas las
  filas al proceso Node) y sólo se proyectan los DTOs de la página. En el commit limpio `d513aee` los
  peores casos 100k de empresa completa bajaron de ~24 s p50 a ~1.30–1.37 s p50 a c=1 (10k ~51 ms
  agregado `pg-read-models`); la ventana estrecha quedó ~1.08 s y el cursor profundo ~195 ms
  (`listGrants`) / ~126 ms (`listClaims`) a 100k. No se agregó migración `0018` (los índices
  existentes + `0017` alcanzan con el pushdown). Trade-off conocido: status raro sin `total`
  (`terminated`) pasó de ~100 ms histórico a ~1.19 s a 100k porque evalúa el estado SQL completo en
  vez de cortar al primer chunk, pero un status vacío evita el scan completo de ~24 s. Los casos
  worst-case siguen acotados a 4 muestras y concurrencia efectiva `min(perfil, 4)` (los valores
  c=8/16/32 son sustitutos `effective-4`, no mediciones reales a esas concurrencias), y el warmup de
  esos casos también se acota. **1M sigue Sin verificar** por espacio temporal del host. `pnpm check` raíz final: exit 0 en intento 2 (intento 1 con fallo ajeno de pricing-postgres bajo carga; warranty core 216/216 y postgres 121/121 verdes en intento 2), lint y format:check verdes (Log L73). El overhead
  de escritura de `0017` no se aisló como benchmark dedicado y los datasets de claims en el bench
  están acotados a 100k.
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

| Gate                        | Comando                                                               | Resultado observado                                                                                                                                                                                                                      |
| --------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core build                  | `pnpm --filter @pazos-dev/warranty-core run build`                    | exit 0                                                                                                                                                                                                                                   |
| Core typecheck              | `pnpm --filter @pazos-dev/warranty-core run typecheck`                | exit 0                                                                                                                                                                                                                                   |
| Core tests                  | `pnpm --filter @pazos-dev/warranty-core run test`                     | exit 0 · **216/216** tests (incluye 3 nuevos de `read-consistency.test.mjs` y 4 de `release-readiness.test.mjs`)                                                                                                                         |
| Postgres build              | `pnpm --filter @pazos-dev/warranty-postgres run build`                | exit 0                                                                                                                                                                                                                                   |
| Postgres typecheck          | `pnpm --filter @pazos-dev/warranty-postgres run typecheck`            | exit 0                                                                                                                                                                                                                                   |
| Postgres tests reales       | `pnpm --filter @pazos-dev/warranty-postgres run test`                 | exit 0 · **121/121** tests reales (incluye 4 nuevos de `read-consistency.test.mjs`, 2 de `read-model-pushdown.test.mjs`, 4 de `release-readiness.test.mjs`, 3 de `ttl-idempotency.test.mjs` y migraciones `0001`–`0017` up/down/reapply) |
| Prettier archivos cambiados | `pnpm exec prettier --write <archivos cambiados de engines/warranty>` | exit 0; `format:check` posterior verde                                                                                                                                                                                                   |
| Lint raíz                   | `pnpm lint`                                                           | exit 0 (sólo avisos advisory preexistentes/nuevos de `max-lines`; sin errores)                                                                                                                                                           |
| Format raíz                 | `pnpm format:check`                                                   | exit 0 · "All matched files use Prettier code style!"                                                                                                                                                                                    |
| Bench finales optimizados   | full 10k y 100k query/read sobre commit limpio `d513aee`              | exit 0 · 0 errores inesperados/fallas de invariantes; reportes `bench/results/2026-12-29-d513aee-{full,100k}.md`; 1M Sin verificar por disco                                                                                             |
| `EXPLAIN` finales           | `pg-read-models` sobre cluster temporal                               | capturado en reporte 100k: unfiltered/filtered, pushdown SQL de status/expiring, reservas hijas, ventana estrecha y count de claims; 0 errores                                                                                           |

Notas: `pnpm lint` reporta avisos advisory de `max-lines` en archivos históricos y en los nuevos
tests/harness (mismo patrón del repo; no son errores). Los gates raíz finales se registran en el Log
L67/L69/L71/L73 de `odd/tasks/warranty.md`; los benchmarks finales optimizados 10k/100k se corrieron
sobre el commit limpio `d513aee` y 1M quedó explicitado como Sin verificar por espacio temporal del
host.

## Checklist de release

- [x] Mínimos E2E del plan cubiertos por tests reales (mapa arriba) y sin duplicar suites completas.
- [x] Core memory E2E de release (`release-readiness.test.mjs`) verde en la suite core.
- [x] PostgreSQL E2E de release (`release-readiness.test.mjs`) verde contra PostgreSQL real/RLS.
- [x] Concurrencia, idempotencia durable, rollback, inbox/outbox, ack loss/requeue, RLS deny-default,
      pool reutilizado y FK compuestas/empresa verificados con evidencia observada.
- [x] Prioridad del dueño de consistencia de lecturas concurrentes resuelta: `BEGIN ISOLATION
  LEVEL REPEATABLE READ READ ONLY;` por instantánea en fachada/queries/read models PostgreSQL,
      anidamiento unido, errores tipados de conflicto lectura/escritura, RLS/pool preservados y
      regresión de concurrencia real en `read-consistency.test.mjs` (PG 4 tests + core 3 tests).
- [x] Idempotencia durable post-TTL verificada en PostgreSQL real (`ttl-idempotency.test.mjs`) tras
      borrar claves vencidas por SQL: sin grants/eventos duplicados, conflictos tipados y hechos
      nuevos operativos; paridad memoria de identidad durable por hecho de origen.
- [x] Migraciones `0001`–`0017` up/down/reapply y `down` seguro de `0017` verificados.
- [x] Bench harness de 7 escenarios con seed 42, perfiles, `EXPLAIN ANALYZE`, captura y comandos
      reproducibles; smoke sin errores ni invariantes rotas; casos worst-case acotados documentados
      como sustitutos `profile-N/effective-M` con warmup acotado.
- [x] Read models PostgreSQL optimizados (pushdown SQL de estado/vigencia con paridad
      memoria/PostgreSQL en `read-model-pushdown.test.mjs`, sin migración `0018`), con benchmarks
      finales 10k/100k sobre commit limpio `d513aee`; 1M sigue **Sin verificar**.
- [x] Gates locales core/postgres build+typecheck+test, prettier, lint y format:check verdes.
- [x] Corridas finales optimizadas de benchmark 10k full y 100k query/read sobre commit limpio
      `d513aee` con reportes generados, casos worst-case/historias hijas y 0 errores inesperados; 1M
      declarado **Sin verificar** por falta de espacio temporal (sin números inventados).
- [ ] CI remoto verde: **bloqueado por facturación/límite de gasto de la cuenta de GitHub**
      (anotación de check run de `1210e69`: job no iniciado, sin pasos de runner); no es fallo de
      código/tests y requiere acción del dueño. Sin cambios de workflow.
- [ ] Revisión/aprobación del dueño, merge y publicación de paquetes **no realizados**; no se publica
      versión ni se declara release sin esa aprobación.
- [x] Tablero/issue del ERP modular actualizados al cierre de la task por el padre; espera revisión/merge del dueño.

## Handoff al padre

1. Revisar el diff de `engines/warranty/**` (tests core/PG, harness bench, optimización read models
   con `read-model-grant-state.ts` + `read-model-pushdown.test.mjs`, docs y READMEs); no hay cambios
   fuera de `engines/warranty/**` ni se tocó la migración `0017`/anteriores (no se agregó `0018`).
2. Los benchmarks finales optimizados ya están corridos sobre `d513aee` y enlazados arriba; los
   reportes `81b2ce7` quedan como historia pre-optimización y c=8/16/32 como sustitutos acotados
   `effective-4`, no mediciones reales a esas concurrencias. 1M sigue **Sin verificar** por espacio
   temporal del host y CI remoto espera regularización de billing de GitHub.
3. Mantener como límites explícitos: integraciones reales host-owned, retención TTL sin purge,
   trade-off de status raro sin total a 100k (~937 ms vs ~100 ms histórico, con peor caso vacío
   bajando de ~24 s a ~1 s), durabilidad experimental por defecto, recomendaciones pendientes de
   producción (benchmarks durables con fsync/synchronous_commit/full_page_writes on, 1M,
   multiempresa/concurrencia real/CPU-RAM-disco, optimización de estados raros y read model
   especializado sólo si se mide) como **no bloqueantes**, CI bloqueado por billing de GitHub y
   ausencia de SLO/publicación/merge hasta aprobación.
