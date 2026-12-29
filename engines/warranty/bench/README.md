# Benchmarks de Warranty

Carpeta `bench/`: paquete privado `@pazos-dev/warranty-bench`, fuera de `packages/`, para medir de
forma reproducible el baseline del motor de garantías (T10.9): altas de grants, activación con slices
parciales de factura, consultas de cobertura/listados, consumo de hechos de Billing con inbox/replay y
protocolo outbox sobre PostgreSQL real. No corre como parte de `pnpm check`: no tiene `test`, `build`
ni `typecheck`, y se ejecuta a mano.

El paquete no agrega dependencias externas nuevas ni modifica el lockfile raíz: importa los paquetes
del motor por rutas relativas a sus `dist/` (`../../packages/core/dist/internal.js` (barrel interno para el harness del monorepo; no es superficie pública del paquete) y
`../../packages/postgres/dist/index.js`) y resuelve `pg` desde el paquete `warranty-postgres` con
`createRequire`. No importa ni copia lógica específica de Billing: replica la forma genérica del
mensaje v1 `billing.warranty-grant-requested` como fixture local.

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

Perfil completo (5 escenarios, concurrencias `1/8/16/32`, dataset `10000`, 3 repeticiones, semilla
42):

```bash
node engines/warranty/bench/src/main.mjs --profile=full
```

Sanity rápida sin escribir reporte:

```bash
node engines/warranty/bench/src/main.mjs --profile=quick --no-write
```

Baseline acotado o con otro dataset:

```bash
node engines/warranty/bench/src/main.mjs --profile=full --runs=1 --datasets=10000
node engines/warranty/bench/src/main.mjs --profile=quick --scenarios=pg-queries --datasets=10000,100000 --runs=1 --no-write
```

El reporte Markdown se escribe por defecto en `results/<fecha-utc>-<commit>.md` (commit corto de 7
caracteres o `unknown` si no hay git). `--output=ruta` cambia el destino y `--no-write` no escribe
archivo. No editar fechas, commits ni resultados a mano: el entorno observado se informa en el archivo
generado.

## Perfiles y parámetros

| Perfil | Escenarios | Concurrencias | Datasets | Repeticiones | Seed | Warmups | Lote outbox |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `quick` | los 5 | `1/8` | `1000` | `1` | `42` | `4/2/2/4/4` (register/activate/queries/inbox/outbox) | `4` |
| `full` | los 5 | `1/8/16/32` | `10000` | `3` | `42` | `8/4/4/8/8` | `1` |
| `stress` | los 5 | `16/32` | `100000` | `2` | `42` | `8/4/4/8/8` | `1` |

Iteraciones/unidades por caso en `full`: `register=128`, `activate=128`, `queries=320`, `inbox=128`,
`outboxGrants=64` (cada grant produce 2 mensajes outbox: `grant-registered` y `grant-activated`; en
`requeue` se usan la mitad de grants porque cada mensaje se procesa dos veces y así quedan >=128
pasadas de mensaje por caso). En `full`, cada caso de `pg-queries` mide 320 llamadas y los demás
escenarios miden >=128 muestras por caso (`outbox` con lote 1: 128 claims en `done` y 128 pasadas de
mensaje en `requeue`, más los claims vacíos finales por worker; el reporte muestra la columna
`muestras`). `quick` usa `16/16/32/16/32` como sanity con menos muestras (no es baseline de p99) y
`stress` usa `160/128/320/160/64`. `--iterations=N` pisa todos los conteos de
trabajo y `--warmup=N` pisa todos los warmups; los warmups efectivos por caso son
`max(configurado, concurrencia)` para cubrir a todos los workers y conexiones del pool.

Los datasets configurables son `10000`, `100000` y `1000000` para `pg-queries`; el reporte declara
cuáles se ejecutaron y cuáles quedaron en "Sin verificar". `--datasets=10000,100000` y
`--datasets=1000000` son válidos si la máquina aguanta la siembra.

## Flags

`--help` los imprime. Defaults entre paréntesis.

| Flag | Qué hace | Defecto |
| --- | --- | --- |
| `--scenarios=a,b` | escenarios a correr (sin nombres duplicados; repetir el flag es error) | los 5 según perfil |
| `--profile=full\|quick\|stress` | perfil de parámetros | `full` |
| `--datasets=a,b` | tamaños sembrados para `pg-queries` | según perfil |
| `--concurrencies=a,b` | concurrencias de los escenarios PostgreSQL | `1,8,16,32` en `full` |
| `--runs=N` | repeticiones medidas por escenario | `3` (`quick` 1, `stress` 2) |
| `--seed=N` | semilla PRNG entera sin signo | `42` |
| `--iterations=N` | pisa las llamadas/unidades por caso de todos los escenarios | según perfil |
| `--warmup=N` | pisa el warmup de todos los escenarios | según perfil |
| `--outbox-batch=N` | tamaño de lote de claim de `pg-outbox-protocol` | `1` en `full`/`stress`, `4` en `quick` |
| `--output=ruta` | ruta del reporte Markdown | `results/<fecha-utc>-<commit>.md` |
| `--no-write` | no escribe reporte | `false` |

## Base de datos y configuración

Todos los escenarios usan PostgreSQL real:

- Sin `WARRANTY_BENCH_DATABASE_URL`: se levanta un clúster descartable local con `initdb`/`pg_ctl` en
  `tmpdir` (mismo patrón que el bootstrap de tests de Warranty) con `fsync=off`,
  `full_page_writes=off` y `synchronous_commit=off`. Al terminar se detiene y se borra el directorio
  temporal.
- Con `WARRANTY_BENCH_DATABASE_URL`: la URL apunta a un servidor administrativo (no a la base de
  negocio); se crea una base temporal `warranty_bench_<hex>` y un rol
  `warranty_bench_app_<hex>` (login, sin dueño, sin `CREATEROLE`/`CREATEDB` ni `BYPASSRLS`), se
  aplican todas las migraciones `0001`–`0009` de `@pazos-dev/warranty-postgres`, se otorgan permisos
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

Para `pg-queries`, el dataset de 10k/100k/1M grants se siembra por lotes SQL dentro de una transacción
con `app.company_id` activo; los snapshots congelados se construyen con la API pública de dominio
(`WarrantyPolicy`/`WarrantyPolicySnapshot`) para que la forma sea válida y el costo de siembra no
domine la medición. Las lecturas medidas usadas son siempre `GrantQueries` públicas
(`getCoverage`, `listGrants`, `listCoverage`, `findGrantsByUnit`, `listExpiringGrants`).

## Escenarios

| Escenario | Qué mide |
| --- | --- |
| `pg-register-grants` | Alta de grants con mezcla determinista de billing por cantidad, billing por unidad, manual e import; cada alta debe persistir su grant y su evento outbox `warranty.grant-registered` en la misma UoW. |
| `pg-activate-grants` | Activación de grants `startsOn: invoice` con slices parciales `4+6` sobre `10` (lectura de cobertura con `pending=6/available=4` y luego `pending=0/available=10`) y activación `delivery` con lectura de cobertura; verifica eventos `warranty.grant-activated` y `grant_invoice_slices`. |
| `pg-queries` | `getCoverage`, `listGrants`, `listCoverage`, `findGrantsByUnit` y `listExpiringGrants` sobre datasets de 10k/100k/1M con filtros selectivos (`counterpartyId`, `unitId`, ventana de expiración). Los listados no tienen cursor/paginación todavía; se documenta la limitación y la deuda N+1 de cobertura/listados. |
| `pg-inbox-consume` | Consumo de hechos v1 de Billing con forma real (cantidad, unidad, recepción y devolución que no crea grant), inbox atómico, replay idempotente exacto y replay conflictivo esperado (`IdempotencyKeyConflictError`) contado como conflicto esperado. |
| `pg-outbox-protocol` | Claim concurrente de eventos de grants (`warranty.grant-registered` y `warranty.grant-activated`) con `renewLease`, `markDone` y camino `markFailed` + `requeue` + re-claim + `markDone`; valida estados padre/hijos y contadores del protocolo. |

Cada caso ejecuta warmup separado antes de la medición; el warmup no entra en percentiles ni ops/s
medidos. La cantidad de tareas/grants de warmup por caso es `max(configurado, concurrencia)` para
tener al menos trabajo para todos los workers y calentar todas las conexiones del pool de aplicación.
Cada escenario pasa la concurrencia solicitada y sus operaciones; el runner crea exactamente
`min(concurrencia_solicitada, operaciones)` workers y los mantiene tomando trabajo de la cola hasta
agotarla (en `pg-outbox-protocol` la cola son los mensajes/claim del outbox).

## Concurrencia efectiva y muestras

El runner registra `workers iniciados` y el pico de operaciones simultáneas en vuelo (`conc efectiva`)
en cada caso. Las tablas y el resumen muestran `conc solicitada` y `conc efectiva/workers` por
repetición y por caso. Si `conc efectiva` no alcanza la concurrencia solicitada (por ejemplo porque
las operaciones no alcanzan para crear `min(solicitada, operaciones)` workers, o un worker no llegó a
operar) el bench lo lista como falla funcional/invariante y termina con código distinto de 0; no
etiqueta una muestra corta como si hubiera corrido a la concurrencia pedida. En `full`, el diseño de
workloads garantiza `operaciones >> max(concurrencias)` en los 5 escenarios y `pg-queries` mide 320
muestras por caso; el tamaño de muestra real se publica en la columna `muestras`.

## Métricas y reporte

- **Timing exacto**: latencias por llamada con `process.hrtime.bigint()` en ms, ordenadas y tomadas
  por rango más cercano para p50/p95/p99; sin histogramas ni aproximaciones. `full` busca >=320
  muestras por caso en `pg-queries` y >=128 en los demás escenarios; la columna `muestras` documenta
  las llamadas medidas reales por caso.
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
  inesperados, conflictos no previstos o fallas de invariantes (conteos, eventos, cobertura),
  nunca por latencia.
- **Datasets**: el reporte declara como ejecutados solo los datasets realmente ejercitados por los
  escenarios seleccionados (`pg-queries`); si `pg-queries` no está en `--scenarios`, los datasets
  configurados no cuentan como ejecutados. Los tamaños no corridos quedan en "Sin verificar".

## Límites

- **Fase 3 únicamente**: no existen todavía reclamos, resoluciones, ejecuciones, transferencias de
  cobertura ni integración con WorkOrder (Fase 5); este baseline no los mide ni los simula.
- **Sin integraciones reales**: Warranty no importa ni ejecuta Billing, Inventory, Documents ni
  WorkOrder. Los hechos de Billing se prueban con fixtures locales de la forma v1 real; no hay broker,
  red real ni consumidores externos.
- **Listados sin cursor/limit**: `listGrants`, `listCoverage` y `listExpiringGrants` aún no tienen
  paginación por cursor; el bench usa filtros selectivos para acotar resultados y documenta la deuda
  N+1 de cobertura/listados registrada para T10.15. No se inventan métricas de paginación que la API
  no soporta.
- **Un solo proceso/máquina**: lo medido es el costo del core y del adaptador contra PostgreSQL local;
  no hay hosts separados ni varios procesos. El clúster descartable usa settings no durables heredados
  del bootstrap de tests; si se usa `WARRANTY_BENCH_DATABASE_URL`, vale lo que informe el reporte.
- **Sin optimizaciones ni garantías de producción**: el bench mide el esquema y el código tal cual, sin
  índices extra ni cachés. No reemplaza las suites de RLS, concurrencia, idempotencia ni gates de CI;
  no hay presupuesto de CI ni validación de integraciones externas.

## Última corrida real

Ver el archivo real en `results/` (fecha UTC + commit). El reporte incluye todos los números crudos,
entorno, parámetros, datasets ejecutados/no ejecutados, durabilidad efectiva y cualquier falla de
invariantes de esa corrida de esta máquina.
