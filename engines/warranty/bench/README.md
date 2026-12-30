# Benchmarks de Warranty

Carpeta `bench/`: paquete privado `@pazos-dev/warranty-bench`, fuera de `packages/`, para medir de
forma reproducible el motor de garantías sobre PostgreSQL real: altas de grants, activación con
slices parciales de factura, flujos end-to-end de reclamos/resoluciones/ejecuciones/reemplazos,
consultas y read models paginados, consumo de hechos de Billing con inbox/replay y protocolo outbox.
No corre como parte de `pnpm check`: no tiene `test`, `build` ni `typecheck`, y se ejecuta a mano.

El paquete no agrega dependencias externas nuevas ni modifica el lockfile raíz: importa los paquetes
del motor por rutas relativas a sus `dist/` (`../../packages/core/dist/index.js` para la fachada
pública, `../../packages/core/dist/internal.js` sólo donde el harness histórico usa comandos/stores
internos, y `../../packages/postgres/dist/index.js`) y resuelve `pg` desde el paquete
`warranty-postgres` con `createRequire`. No importa ni copia lógica específica de Billing: replica la
forma genérica del mensaje v1 `billing.warranty-grant-requested` como fixture local.

Antes de correrlo, los paquetes del motor tienen que estar construidos (los imports resuelven a
`dist/`):

```bash
pnpm --filter @pazos-dev/warranty-core build
pnpm --filter @pazos-dev/warranty-postgres build
```

## Cómo correrlo

```bash
node engines/warranty/bench/src/main.mjs
# o, si el workspace ya tiene el paquete enlazado:
pnpm --filter @pazos-dev/warranty-bench run bench -- --profile=full
```

Perfil completo (7 escenarios, concurrencias `1/8/16/32`, dataset `10000`, 3 repeticiones, semilla
42):

```bash
node engines/warranty/bench/src/main.mjs --profile=full
```

Sanity rápida sin escribir reporte:

```bash
node engines/warranty/bench/src/main.mjs --profile=quick --no-write
```

Escenarios nuevos por separado (smoke o corridas acotadas):

```bash
node engines/warranty/bench/src/main.mjs --profile=quick \
  --scenarios=pg-claims-executions,pg-read-models --no-write

node engines/warranty/bench/src/main.mjs --scenarios=pg-read-models \
  --datasets=100000 --concurrencies=1,8 --runs=1 --iterations=320 --no-write
```

El reporte incluye percentiles p50/p95/p99, ops/s, errores/conflictos, RSS/heap/maxRSS, locks,
CPU user/sys por repetición y tamaño de base/data dir en disco. El reporte Markdown se escribe por defecto en `results/<fecha-utc>-<commit>.md` (commit corto de 7
caracteres o `unknown` si no hay git). `--output=ruta` cambia el destino y `--no-write` no escribe
archivo. No editar fechas, commits ni resultados a mano: el entorno observado se informa en el archivo
generado. Para la evidencia final de release, correr sobre un commit limpio y conservar el reporte
generado (los comandos recomendados están en `docs/readiness.md`).

## Perfiles y parámetros

| Perfil   | Escenarios | Concurrencias | Datasets | Repeticiones | Seed | Warmups                                                                    | Lote outbox |
| -------- | ---------- | ------------- | -------- | ------------ | ---- | -------------------------------------------------------------------------- | ----------- |
| `quick`  | los 7      | `1/8`         | `1000`   | `1`          | `42` | `4/2/2/2/2/4/4` (register/activate/claims/queries/readModels/inbox/outbox) | `4`         |
| `full`   | los 7      | `1/8/16/32`   | `10000`  | `3`          | `42` | `8/4/4/4/4/8/8`                                                            | `1`         |
| `stress` | los 7      | `16/32`       | `100000` | `2`          | `42` | `8/4/4/4/4/8/8`                                                            | `1`         |

Iteraciones/unidades por caso en `full`: `register=128`, `activate=128`, `claims=32` flujos
end-to-end, `queries=320` llamadas, `readModels=128` llamadas por consulta, `inbox=128`,
`outboxGrants=64` (cada grant produce 2 mensajes outbox: `grant-registered` y `grant-activated`; en
`requeue` se usan la mitad de grants porque cada mensaje se procesa dos veces y así quedan >=128
pasadas de mensaje por caso). En `quick` los conteos son `16/16/8/32/16/16/32`; en `stress`,
`160/128/32/320/128/160/64`. `pg-claims-executions` mide flujos completos de 7–10 comandos cada uno
por muestra (no una sola llamada); sus contadores reportan `flows`, `commands`, `executions` y
`transfers`. `--iterations=N` pisa todos los conteos de trabajo (incluidos `claims` y `readModels`)
y `--warmup=N` pisa todos los warmups; los warmups efectivos por caso son
`max(configurado, concurrencia)` para cubrir a todos los workers y conexiones del pool. En los casos
worst-case acotados de `pg-read-models` el warmup se acota a
`min(muestras, max(configurado, concurrencia_efectiva))` y el parámetro `warmupCalls` declara las
tareas ejecutadas.

En `pg-read-models`, los casos worst-case de empresa completa y la paginación profunda tienen un
tope de **4 muestras por caso** (`sampleMode: "capped-worst-case"`, `maxCalls: 4` en parámetros),
incluso si `--iterations` es mayor. Se ejecutan como **sustitutos acotados** de la concurrencia del
perfil: la concurrencia efectiva solicitada es `min(concurrencia_perfil, 4)` (nunca la nominal del
perfil), el nombre del caso usa `profile-N/effective-M`, y los parámetros declaran `concurrency`
(efectiva), `profileConcurrency` (nominal cuando se recorta), `maxCalls`, `calls`, `warmupCalls` y
`sampleMode`; así el reporte no declara concurrencia no alcanzada ni corridas absurdas sobre
10k/100k/1M. El resto de los casos de `pg-read-models` mantiene `readModels` llamadas y la
concurrencia completa del perfil.

Los datasets configurables son `10000`, `100000` y `1000000`. `pg-queries` y `pg-read-models`
siembran grants de 10k/100k/1M; `pg-read-models` agrega políticas/asignaciones y claims por SQL
masivo con tope `min(dataset, 100000)` claims (documentado en parámetros y metodología). El reporte
declara cuáles datasets se ejecutaron y cuáles quedaron en "Sin verificar". `--datasets=10000,100000`
y `--datasets=1000000` son válidos si la máquina aguanta la siembra.

## Flags

`--help` los imprime. Defaults entre paréntesis.

| Flag                            | Qué hace                                                               | Defecto                                |
| ------------------------------- | ---------------------------------------------------------------------- | -------------------------------------- |
| `--scenarios=a,b`               | escenarios a correr (sin nombres duplicados; repetir el flag es error) | los 7 según perfil                     |
| `--profile=full\|quick\|stress` | perfil de parámetros                                                   | `full`                                 |
| `--datasets=a,b`                | tamaños sembrados para `pg-queries` y `pg-read-models`                 | según perfil                           |
| `--concurrencies=a,b`           | concurrencias de los escenarios PostgreSQL                             | `1,8,16,32` en `full`                  |
| `--runs=N`                      | repeticiones medidas por escenario                                     | `3` (`quick` 1, `stress` 2)            |
| `--seed=N`                      | semilla PRNG entera sin signo                                          | `42`                                   |
| `--iterations=N`                | pisa las llamadas/unidades/flujos por caso de todos los escenarios     | según perfil                           |
| `--warmup=N`                    | pisa el warmup de todos los escenarios                                 | según perfil                           |
| `--outbox-batch=N`              | tamaño de lote de claim de `pg-outbox-protocol`                        | `1` en `full`/`stress`, `4` en `quick` |
| `--output=ruta`                 | ruta del reporte Markdown                                              | `results/<fecha-utc>-<commit>.md`      |
| `--no-write`                    | no escribe reporte                                                     | `false`                                |

## Base de datos y configuración

Todos los escenarios usan PostgreSQL real:

- Sin `WARRANTY_BENCH_DATABASE_URL`: se levanta un clúster descartable local con `initdb`/`pg_ctl` en
  `tmpdir` (`TMPDIR` controla la ubicación; usar un disco con espacio para 1M/durable) con
  `--durability=experimental` (defecto: `fsync=off`, `full_page_writes=off`,
  `synchronous_commit=off`) o `--durability=durable` (`fsync=on`, `synchronous_commit=on`,
  `full_page_writes=on`); el reporte declara settings efectivos, filesystem temporal (tmpfs/disco)
  y tamaño de base/data dir, y clasifica `experimental` vs `durable-settings` (no certifica hardware
  de producción). Al terminar se detiene y se borra el directorio temporal.
- Con `WARRANTY_BENCH_DATABASE_URL`: la URL apunta a un servidor administrativo (no a la base de
  negocio); se crea una base temporal `warranty_bench_<hex>` y un rol
  `warranty_bench_app_<hex>` (login, sin dueño, sin `CREATEROLE`/`CREATEDB` ni `BYPASSRLS`), se
  aplican todas las migraciones `0001`–`0017` de `@pazos-dev/warranty-postgres`, se otorgan permisos
  de tablas del schema `warranty` al rol y se borra todo al finalizar. Nunca se usa la base
  administrativa para las mediciones ni se lee `DATABASE_URL`.
- Se rechaza `NODE_ENV=production`.

La salida y el reporte incluyen la versión de PostgreSQL y los valores efectivos de `fsync`,
`synchronous_commit` y `full_page_writes`, junto con su origen y clasificación: `experimental` (no
durable) o `production-like` (settings durables en servidor explícito, sin ser presupuesto de
producción). El clúster descartable y cualquier setting en `off` se marcan como experimentales.

Cada repetición abre su propio pool de aplicación con `max = max(concurrencias) + 2` (34 en `full`) y
lo cierra al terminar; el pool administrativo se usa aparte para bootstrap y monitoreo de locks. Cada
unidad de trabajo fija `app.company_id` con `set_config(..., true)` y corre con RLS forzada usando el
rol de aplicación sin BYPASSRLS. Cada caso usa una empresa/scope propio para aislarse entre
repeticiones y casos.

## Datos sintéticos y semilla

Todos los datos son sintéticos y deterministas con PRNG **Mulberry32** de 32 bits y semilla fija
**42** (override `--seed=N`). Los datasets y las mezclas de trabajo se generan siempre con la misma
semilla; no se lee ningún dato real ni se usan bases compartidas. La reproducibilidad de los datos no
implica reproducibilidad exacta de latencias: dependen del host, del estado del clúster, del JIT y de
la carga del sistema.

Para `pg-queries` y `pg-read-models`, el dataset de 10k/100k/1M grants se siembra por lotes SQL dentro
de una transacción con `app.company_id` activo; los snapshots congelados se construyen con la API
pública de dominio (`WarrantyPolicy`/`WarrantyPolicySnapshot`) para que la forma sea válida y el costo
de siembra no domine la medición. `pg-queries` conserva el dataset base con filtros selectivos.
`pg-read-models` agrega 3 políticas/asignaciones por la API y claims por `generate_series` SQL (tope
100k), y siembra **historias hijas deterministas por módulo** (misma proporción en 10k/100k/1M):

- grants con `starts_on: invoice` y dos slices de factura `4+6` sobre cantidad 10, con activación;
- activaciones `delivery` (y una segunda activación de finalización en un subconjunto);
- cancelaciones, vencimientos tempranos y una cola rara en una ventana estrecha de expiración;
- grants `origin: replacement` con procedencia encadenada al grant anterior;
- claims con revisión/resolución, reservas activas y consumidas, ejecuciones `repair`,
  `refund/terminate` y `replacement/transfer` sobre subconjuntos deterministas.

La siembra verifica por invariante los conteos exactos de cada tabla hija (no sólo `> 0`) para que la
proyección y los scans por chunks recorran tablas hijas no vacías. Ejecuta `ANALYZE` sobre
grants/claims y las tablas hijas sembradas con el pool administrativo para que los planes reflejen
estadísticas reales. `pg-claims-executions` siembra grants manuales por SQL y ejecuta los flujos con la
fachada pública (`createWarrantyEngine`).

## Escenarios

| Escenario              | Qué mide                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pg-register-grants`   | Alta de grants con mezcla determinista de billing por cantidad, billing por unidad, manual e import; cada alta debe persistir su grant y su evento outbox `warranty.grant-registered` en la misma UoW.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `pg-activate-grants`   | Activación de grants `startsOn: invoice` con slices parciales `4+6` sobre `10` (lectura de cobertura con `pending=6/available=4` y luego `pending=0/available=10`) y activación `delivery` con lectura de cobertura; verifica eventos `warranty.grant-activated` y `grant_invoice_slices`.                                                                                                                                                                                                                                                                                                                                                                                   |
| `pg-claims-executions` | Flujos end-to-end por la fachada pública: `mixed-5-unit` (open/startReview/revise/approve/startExecution/confirmExecution parcial repair/revise tras ejecución/refund terminate/replacement/reject), `repair-partial` (dos confirmaciones parciales hasta resolver) y `replacement-chain` (dos reemplazos encadenados); verifica invariantes de saldo, ejecuciones, transferencias y eventos outbox por topic.                                                                                                                                                                                                                                                               |
| `pg-queries`           | Baseline con `GrantQueries` interno (`getCoverage`, `listGrants`, `listCoverage`, `findGrantsByUnit`, `listExpiringGrants`) con filtros selectivos sobre datasets de 10k/100k/1M; la fachada paginada se mide en `pg-read-models`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pg-read-models`       | Fachada pública y read models paginados: casos selectivos (`counterpartyId=party-1`) y **worst-case de empresa completa sin counterparty/direction** para `listGrants`/`listCoverage` con `status`/`at`/`total`, status poco frecuente (`terminated`), `listExpiringGrants` con `at` obligatorio en ventana normal con `total` y ventana estrecha con pocos resultados, `listClaims` sin filtros con `total`; paginación avanzada con cursor desde offset profundo para grants y claims verificando continuidad sin duplicados/huecos; valida rechazo sin `at`, verifica historias hijas no vacías y captura `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` del SQL real emitido. |
| `pg-inbox-consume`     | Consumo de hechos v1 de Billing con forma real (cantidad, unidad, recepción y devolución que no crea grant), inbox atómico, replay idempotente exacto y replay conflictivo esperado (`IdempotencyKeyConflictError`) contado como conflicto esperado.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pg-outbox-protocol`   | Claim concurrente de eventos de grants (`warranty.grant-registered` y `warranty.grant-activated`) con `renewLease`, `markDone` y camino `markFailed` + `requeue` + re-claim + `markDone`; valida estados padre/hijos y contadores del protocolo.                                                                                                                                                                                                                                                                                                                                                                                                                             |

Cada caso ejecuta warmup separado antes de la medición; el warmup no entra en percentiles ni ops/s
medidos. La cantidad de tareas/grants de warmup por caso es `max(configurado, concurrencia)` para
tener al menos trabajo para todos los workers y calentar todas las conexiones del pool de aplicación;
en casos worst-case acotados se acota a `min(muestras, max(configurado, concurrencia_efectiva))`.
Cada escenario pasa la concurrencia solicitada y sus operaciones; el runner crea exactamente
`min(concurrencia_solicitada, operaciones)` workers y los mantiene tomando trabajo de la cola hasta
agotarla (en `pg-outbox-protocol` la cola son los mensajes/claim del outbox).

### EXPLAIN ANALYZE

`pg-read-models` intercepta el SQL que la fachada ejecuta con un pool envolvente y, para cada dataset
y repetición, corre `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` con `app.company_id` fijado y RLS activa
sobre muestras representativas: políticas aplicables; orden de grants sin filtro y con filtro; SQL de
estado pushdown de `listGrants`/`listCoverage` con estado sobre empresa completa; carga de reservas
hijas; SQL pushdown de expiración en ventana normal y ventana estrecha; cursor de claims con y sin
filtro; y count de `listClaims` con `total`. El reporte Markdown agrega una tabla con tiempos de
planning/ejecución y nodo raíz, más el árbol de nodos con relaciones/índices, filas estimadas/reales,
tiempos y buffers. Son planes del SQL realmente emitido por la fachada (sin duplicar reglas de dominio
en el harness); no se fijan umbrales con ellos.

## Concurrencia efectiva y muestras

El runner registra `workers iniciados` y el pico de operaciones simultáneas en vuelo (`conc efectiva`)
en cada caso. Las tablas y el resumen muestran `conc solicitada` y `conc efectiva/workers` por
repetición y por caso. Si `conc efectiva` no alcanza la concurrencia solicitada (por ejemplo porque
las operaciones no alcanzan para crear `min(solicitada, operaciones)` workers, o un worker no llegó a
operar) el bench lo lista como falla funcional/invariante y termina con código distinto de 0; no
etiqueta una muestra corta como si hubiera corrido a la concurrencia pedida. En `full` los workloads
garantizan operaciones `>> max(concurrencias)` en los escenarios de llamadas y `claims=32` con
concurrencia máxima 32 (un flujo end-to-end por worker); la columna `muestras` publica el tamaño
real (`pg-queries` 320 llamadas/caso, `pg-read-models` 128 llamadas/caso en casos selectivos y
hasta 4 en casos worst-case acotados, `pg-claims-executions` 32 flujos/caso, resto >=128
muestras/caso). En los casos worst-case acotados la concurrencia solicitada es
`min(concurrencia_perfil, muestras)` y el reporte lo declara en parámetros (`sampleMode`,
`maxCalls`, `profileConcurrency` cuando aplica).

## Métricas y reporte

- **Timing exacto**: latencias por llamada con `process.hrtime.bigint()` en ms, ordenadas y tomadas
  por rango más cercano para p50/p95/p99; sin histogramas ni aproximaciones. En reclamos cada muestra
  es un flujo completo y los contadores separan comandos, ejecuciones y transferencias.
- **Concurrencia**: `conc solicitada` es la pedida al escenario; `conc efectiva` es el pico de
  operaciones simultáneas en vuelo registrado durante la medición y `workers` los workers iniciados
  (`min(solicitada, operaciones)`). Una diferencia se reporta como falla de invariante. Las muestras
  que agotan la cola (claims vacíos al final de outbox) cuentan como llamadas medidas del caso.
- **ops/s**: llamadas terminadas divididas por el tiempo medido del caso; el agregado del escenario
  suma sus casos secuenciales. En outbox cada llamada medida es un claim + procesamiento del lote;
  con `--outbox-batch=1` (full/stress) cada claim procesa un mensaje, y `--outbox-batch=N` permite
  medir lotes agrupados.
- **Warmup separado**: llamadas, ms y errores de warmup se reportan aparte.
- **Errores y conflictos**: `errores inesperados` y `conflictos esperados` se cuentan y reportan por
  separado. Solo `pg-inbox-consume/conflict-replay` declara conflictos esperados
  (`IdempotencyKeyConflictError`) y su cantidad exacta se valida como invariante.
- **Memoria**: RSS y `heapUsed` antes/después de cada repetición, y pico `maxRSS` del proceso.
- **Contención PostgreSQL**: muestreo cada 25 ms sobre `pg_stat_activity` (`wait_event_type='Lock'`)
  y `pg_locks` no concedidos para la base del bench (muestras, muestras con espera, pico de sesiones
  esperando y pico de locks no concedidos). Es un muestreo, no tiempo acumulado exacto.
- **Entorno**: fecha UTC, commit/rama/cambios sin commit, CPU y cantidad, RAM, Node, versión de
  PostgreSQL y settings efectivos con clasificación de durabilidad, perfil, semilla, flags y comando.
- **Repeticiones**: mediana y rango `[mín–máx]` por escenario y por caso. **No hay umbrales,
  presupuestos ni SLO inventados**; el bench solo termina con código distinto de 0 por errores
  inesperados, conflictos no previstos o fallas de invariantes (conteos, eventos, cobertura), nunca
  por latencia.
- **Datasets**: el reporte declara como ejecutados solo los datasets realmente ejercitados por los
  escenarios seleccionados (`pg-queries`/`pg-read-models`); si ninguno está en `--scenarios`, los
  datasets configurados no cuentan como ejecutados. Los tamaños no corridos quedan en "Sin verificar".
- **EXPLAIN**: los planes capturados se imprimen en el Markdown bajo cada escenario con dataset y
  etiqueta; no reemplazan las métricas por caso.
- **Contadores de read models**: cada caso de `pg-read-models` agrega contadores agregados de su
  trabajo real (`pages`, `items`, `total` según aplique); los casos de paginación profunda reportan
  páginas e ítems recorridos y validan continuidad de ids sin duplicados ni huecos.

## Límites

- **Integraciones reales**: Warranty no importa ni ejecuta Billing, Inventory, Documents ni
  WorkOrder; no hay broker, red real ni consumidores externos. Los hechos de Billing y los comandos
  de reclamo/reemplazo se prueban con fixtures/fachada local; WorkOrder/Billing reales quedan como
  contrato del host.
- **Retención TTL**: las claves de idempotencia tienen expiración SQL pero el purge/job de retención
  es del host y no está implementado en Warranty. La identidad durable post-TTL por hecho de origen,
  inbox y slices/activaciones se verifica contra PostgreSQL real en
  `packages/postgres/tests/ttl-idempotency.test.mjs`; no es una métrica de este bench.
- **Datasets acotados**: grants hasta 1M según recursos; en `pg-read-models` los claims y sus
  historias hijas se siembran hasta 100k para acotar el costo de siembra y se documenta el tope. Un
  dataset 1M no garantiza correr en cualquier host; el reporte deja "Sin verificar" lo no ejecutado.
- **Cobertura de planes**: se captura un SQL representativo por categoría y dataset/repetición
  (incluidos unfiltered/worst-case, chunk scans y carga de reservas hijas), no cada combinación de
  filtro, cursor o página; los filtros seguros ya se empujan y las reglas de `status`/vigencia siguen
  en la proyección de dominio por chunks, ahora apoyada en los índices de cursor de la migración
  `0017` y con historias hijas no vacías en las tablas de lifecycle/slices/reservas/ejecuciones.
- **Sin integraciones ni SLO**: el bench mide el esquema y el código tal cual; no reemplaza las
  suites de RLS, concurrencia, idempotencia, rollback ni gates de CI, y no declara presupuesto de
  producción ni SLO.
- **Durabilidad**: el clúster descartable usa settings no durables y se marca `experimental`; si se
  usa `WARRANTY_BENCH_DATABASE_URL` vale lo que informe el reporte (`production-like` sólo si los
  tres settings están en `on`, sin ser presupuesto de producción).

## Última corrida real

Ver los archivos reales en `results/` (fecha UTC + commit). Los reportes previos de T10.9 cubren el
baseline de Fase 3 (5 escenarios) y no incluyen `pg-claims-executions` ni `pg-read-models`. Los
reportes `2026-12-29-569a645-*` miden la versión previa del harness (sin historias hijas ni casos
worst-case de empresa completa/paginación profunda), por lo que no cubren la cobertura ampliada; la
evidencia final de T10.16 debe regenerarse sobre commit limpio con los comandos de
`docs/readiness.md` y conservar el Markdown con todos los números crudos, entorno, parámetros,
datasets ejecutados/no ejecutados, durabilidad efectiva, planes EXPLAIN y cualquier falla de
invariantes.

Los reportes históricos `2026-12-29-81b2ce7-{full,100k}.md` fueron generados con el harness previo
al recorte de warmup y al pushdown SQL. En esos archivos las filas de casos worst-case con
`profileConcurrency: 8/16/32` muestran `concurrency: 4` en sus parámetros: son sustitutos acotados a
concurrencia efectiva 4 y 4 muestras, **no** mediciones reales a c=8/16/32; el warmup histórico de
esos casos se escaló por error a la concurrencia nominal del perfil (de ahí los ~2243 s de warmup en
100k). El harness actual acota también el warmup y nombra `profile-N/effective-M`; esos reportes se
conservan como evidencia histórica y no reemplazan una corrida limpia con el harness actual.

Medición local post-optimización en worktree (sin commit, cluster experimental; detalle y comandos
en `docs/readiness.md`): las corridas `pg-read-models` a 10k y 100k con `--concurrencies=1 --runs=1
--warmup=4 --iterations=128 --no-write` terminaron exit 0, con 0 errores inesperados/conflictos y 0
fallas de invariantes. En 100k los casos worst-case de empresa completa con `total: true` quedaron
p50 ~1.21–1.24 s (antes ~24 s), la ventana estrecha ~0.70 s y los cursores profundos ~0.20 s
(grants) / ~0.12 s (claims); 10k quedó ~105–111 ms en los tres totales peores. **1M sigue Sin
verificar** (espacio temporal del host); no se inventan cifras 1M.

## Resultados producción-tuning (2026-12-30, commit `d4e5c2e`)

- `results/2026-12-30-d4e5c2e-full.md` (full 10k experimental, 7 escenarios, 0 errores).
- `results/2026-12-30-d4e5c2e-100k.md` (100k query/read, 0 errores; worst-case c=1 ~1.5–1.65 s; `terminated` ~89 ms con prefiltro SQL).
- `results/2026-12-30-d4e5c2e-1m.md` (1M experimental con `TMPDIR=/var/tmp/warranty-bench-tmp`; base 3727 MB/data dir 4758 MB; peores casos c=1 ~16.1–16.5 s, `terminated` ~89 ms, claims total ~45 ms, cursor profundo 249/145 ms; c=8 sustituto effective-4 ~22.5–26.8 s).
- `results/2026-12-30-d4e5c2e-durable.md` (durable 10k en disco, `fsync=on`, `synchronous_commit=on`, `full_page_writes=on`, `durable-settings`; queries 236.6 ops/s, read-models 59.0, claims 9.5, register 194.4).
- Los reportes incluyen CPU user/sys, tamaño de base/data dir, filesystem temporal y settings efectivos; no certifican hardware de producción.
