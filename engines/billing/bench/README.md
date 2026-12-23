# Benchmarks de Billing

Carpeta `bench/`: paquete privado `@pazos-dev/billing-bench`, fuera de `packages/`, para medir de forma
reproducible el cálculo, los casos críticos del motor comercial Billing y una carga mixta
concurrente de estrés. No corre como parte de
`pnpm check`: no tiene `test`, `build` ni `typecheck`, y se ejecuta a mano con `pnpm --filter
@pazos-dev/billing-bench run bench`. Sí entra en `pnpm lint` y `pnpm format:check` porque vive en el
workspace.

El paquete no agrega dependencias externas nuevas: usa los built-ins de Node, `@pazos-dev/money`,
`@pazos-dev/billing-core`, `@pazos-dev/billing-postgres` y `pg` (ya usado por el adaptador).

## Cómo correrlo

Antes de correrlo, construir los paquetes del workspace (los imports resuelven por `exports` a
`dist/`):

```bash
pnpm install
pnpm build
pnpm --filter @pazos-dev/billing-bench run bench
```

Perfil completo con los parámetros medidos por defecto:

```bash
pnpm --filter @pazos-dev/billing-bench run bench -- --profile=full
```

Sanity rápida (mismos escenarios con menos llamadas, sin escribir `results/`):

```bash
pnpm --filter @pazos-dev/billing-bench run bench -- --profile=quick --no-write
```

Perfil de estrés (solo `pg-stress-mixed`, rampa `4/8/16/32`, 5 s por etapa y 2 repeticiones):

```bash
pnpm --filter @pazos-dev/billing-bench run bench -- --profile=stress
```

Sanity corta de estrés por flags (sin escribir reporte):

```bash
pnpm --filter @pazos-dev/billing-bench run bench -- \
  --scenarios=pg-stress-mixed --workers=2,4 --stress-seconds=1 --runs=1 --no-write
```

Un subconjunto de escenarios y parámetros se puede acotar por flags:

```bash
pnpm --filter @pazos-dev/billing-bench run bench -- --scenarios=core-calculation,pg-issue-series \
  --lines=10,100 --workers=1,4 --iterations=10 --runs=1 --no-write
```

Salida: imprime entorno, tablas por repetición, mediana/rango y casos en stdout, y escribe el reporte
Markdown real en `results/<fecha-utc>-<commit>.md` (commit corto de 7 caracteres o `unknown` si no
hay git). El nombre de fecha y commit sale del entorno observado; no se fija a mano.

## Base de datos y configuración

Los escenarios `core-*` no tocan PostgreSQL. Los `pg-*` usan PostgreSQL real:

- Sin `BILLING_BENCH_DATABASE_URL`: se levanta un clúster descartable local con `initdb`/`pg_ctl` en
  `tmpdir` (mismo patrón que el bootstrap de tests de Billing), con `fsync=off`,
  `full_page_writes=off` y `synchronous_commit=off`. Al terminar se detiene y se borra el directorio
  temporal.
- Con `BILLING_BENCH_DATABASE_URL`: la URL apunta a un servidor administrativo; se crea una base
  temporal `billing_bench_<hex>` y un rol `billing_bench_app_<hex>` (login, sin dueño, sin
  `CREATEROLE`/`CREATEDB` ni `BYPASSRLS`), se aplican TODAS las migraciones `0001`–`0012`, se otorgan
  permisos de tablas del schema `billing` al rol y se borra todo al finalizar. Nunca se usa la base
  administrativa para las mediciones.

La salida y el reporte incluyen la versión de PostgreSQL y los valores efectivos de `fsync`,
`synchronous_commit` y `full_page_writes` (si se apunta a un servidor durable, se refleja ahí). Las
cifras del clúster descartable no son durables y no sirven para presupuestar producción.

Cada repetición abre su propio `BillingDb.connect({ connectionString, max })` con
`max = max(workers configurados, query concurrency) + 2` (18 por defecto con workers `1/4/16`,
34 con la rampa de estrés `4/8/16/32`) y el resto de defaults de `pg`; se cierra al terminar. Cada
transacción fija `app.company_id` con `set_config(..., true)` y corre con RLS forzada usando el rol de
aplicación. Cada caso usa una empresa/scope propio para aislarse entre repeticiones y casos.

## Datos sintéticos y semilla

Todos los datos son sintéticos y deterministas con PRNG **Mulberry32** de 32 bits y semilla fija
**20261220** (override `--seed=N`, entero sin signo). Cada dataset/caso arranca el PRNG en la semilla
para que la misma corrida genere exactamente las mismas cantidades, precios, impuestos y filas. No se
lee ningún dato real ni se usan bases compartidas.

Los escenarios de emisión crean una venta confirmada con una línea de servicio, una serie interna y
borradores de factura por cada unidad de trabajo; las mediciones ejecutan la emisión real con
obligaciones, posting job, fiscal y outbox. Los de consultas siembran facturas por lotes SQL con
líneas y fuentes válidas para el codec real (`sale`/`purchase`, estados `draft`/`issued`, 10 terceros)
y miden `InvoiceQueries.list` con filtros y keyset.

## Escenarios

| Escenario | Qué mide | Parámetros por defecto (full) |
| --- | --- | --- |
| `core-calculation` | `CommercialCalculation.calculate` con dos impuestos (21% y 5%), descuento por línea y descuento global 7% repartido; modo `HALF_UP`; matriz líneas × inclusivo/exclusivo × `per-line`/`per-tax` | líneas `10,100,500`; 12 casos; `--iterations`=20 y warmup=2 por caso |
| `core-obligations-posting` | `PaymentPlan.obligations` en 12 cuotas y `PostingJobBuilder.fromInvoice` sobre factura emitida con líneas, impuestos y descuentos | líneas `100,1000`; 2 operaciones por tamaño; `--iterations`=10 y warmup=1 |
| `pg-issue-series` | Emisión concurrente de facturas sobre la misma serie interna y la misma línea de origen; atomicidad con obligaciones/posting/fiscal/outbox; locks de serie y consumo | `workers=1,4,16`; `--iterations`=48 facturas por caso; warmup=`max(4, workers)` |
| `pg-source-consumption` | Facturación parcial concurrente sobre una misma línea confirmada con cupo al 60% de los intentos (mínimo 1): parciales que agotan el cupo y rechazos esperados `InvoiceSourceQuantityExceededError` | `workers=1,4,16`; 48 intentos por caso, cupo 28; warmup=`max(4, workers)` |
| `pg-outbox-claim` | Claim de outbox con `FOR UPDATE SKIP LOCKED` más acknowledge en el mismo lote por trabajadores concurrentes | `workers=1,4,16`; 200 mensajes; lote 20; warmup=`max(20, workers)` |
| `pg-queries` | `InvoiceQueries.list` keyset con filtros (`status=issued`, `partyId=party-3`, `direction=purchase + status=issued`, `status=issued` con cursor tras la mitad) sobre dataset sembrado | datasets `1000,10000`; 15 llamadas por filtro; límite 50; concurrencia 1; warmup=2 |
| `pg-idempotency-replay` | Replay/reclamo concurrente de la misma clave idempotente con huella fija: una adquisición y el resto replay del resultado persistido | `workers=1,4,16`; 48 llamadas por caso; warmup=`max(4, workers)` |
| `pg-stress-mixed` | Carga mixta concurrente por duración: flujo de orden (venta confirmada, borrador y emisión atómica sobre serie interna compartida), consultas CQRS keyset, claim+ack de outbox generado por la orden y replay idempotente de clave compartida | `workers=4,8,16,32` y `stress-seconds=5` en perfil `stress`; warmup de 1 s por etapa |

Perfil `quick`: mismas matrices de líneas/workers/datasets, con 3 repeticiones por defecto (usar
`--runs=1` para acortar) y menos llamadas por caso (core 3, obligaciones 2, emisión/consumo 8, outbox
40 con lote 10, consultas 3, idempotencia 8; warmups 1/2/4 según escenario). `--iterations` pisa el
conteo de llamadas/unidades por caso de todos los escenarios y `--warmup` pisa el warmup de todos.

Perfiles: `full` y `quick` conservan por defecto los 7 escenarios base (sin `pg-stress-mixed` para no
explotar la corrida histórica); `stress` corre solo `pg-stress-mixed` con `workers=4/8/16/32`,
`stress-seconds=5` y `runs=2`. `pg-stress-mixed` siempre se puede seleccionar con
`--scenarios=pg-stress-mixed` en cualquier perfil.

## Flags

`--help` los imprime. Defaults entre paréntesis.

| Flag | Qué hace | Defecto |
| --- | --- | --- |
| `--scenarios=a,b` | escenarios a correr (los 7 base en `full`/`quick`, solo `pg-stress-mixed` en `stress`) | según perfil |
| `--profile=full\|quick\|stress` | perfil de parámetros | `full` |
| `--runs=N` | repeticiones medidas por escenario | `3` (`stress` `2`) |
| `--seed=N` | semilla PRNG | `20261220` |
| `--iterations=N` | pisa llamadas/unidades por caso de todos los escenarios | según perfil |
| `--warmup=N` | pisa el warmup de todos los escenarios | según perfil |
| `--lines=a,b,c` | líneas de `core-calculation` | `10,100,500` |
| `--obligation-lines=a,b` | líneas de `core-obligations-posting` | `100,1000` |
| `--workers=a,b,c` | trabajadores de escenarios PostgreSQL | `1,4,16` |
| `--datasets=a,b` | facturas sembradas para `pg-queries` | `1000,10000` |
| `--outbox-batch=N` | tamaño de lote de `pg-outbox-claim` | `20` (full) |
| `--query-limit=N` | límite keyset de `pg-queries` (1..100) | `50` |
| `--query-concurrency=N` | trabajadores concurrentes de `pg-queries` | `1` |
| `--stress-seconds=N` | segundos por etapa de `pg-stress-mixed` (entero positivo; warmup corto de 1 s antes) | `5` (`quick` `2`) |
| `--no-write` | no escribe `results/<fecha>-<commit>.md` | `false` |

Los escenarios base están acotados por iteraciones/unidades y warmup, no por duración. `pg-stress-mixed`
es un bucle de trabajadores por duración fija `--stress-seconds` (con warmup corto separado) y la
duración total medida se reporta como resultado, no como cota de corte.

## Stress mixto (`pg-stress-mixed`)

Metodología de la carga de estrés:

- Cada etapa fija una concurrencia `--workers=N` y corre un warmup corto de 1 s sobre una empresa/scope
  aislado, seguido de una ventana medida de `--stress-seconds` segundos sobre otra empresa/scope. Los
  workers son un bucle cerrado que encadena solicitudes hasta agotar la ventana; las operaciones ya
  iniciadas terminan y la duración real medida se informa.
- La mezcla rota de forma determinista por worker e iteración entre las cuatro operaciones; cada una
  se mide como una solicitud, así que `ops/s` es solicitudes totales por segundo:
  1. **Orden de negocio**: crea y confirma una venta de servicio con ids únicos, crea el borrador de
     factura desde esa venta y emite la factura atómicamente con clave idempotente única. La serie
     documental interna es compartida por la empresa de la etapa para producir contención real de
     locks; la emisión genera obligaciones, posting job y mensajes de outbox (`invoice-issued` y
     `posting-requested`) y el mismo flujo agrega las entregas del consumidor de la etapa.
  2. **Consultas CQRS**: `InvoiceQueries.list` con filtros `status=issued`, `direction=sale`,
     `partyId=party-1` y keyset con cursor `after` sobre las facturas emitidas de la etapa, con
     `--query-limit`.
  3. **Outbox**: `claim` con `FOR UPDATE SKIP LOCKED` y `markDone` de todo el lote reclamado en la misma
     unidad de trabajo. Consume las entregas generadas por las órdenes/emisiones de la etapa. Un lote
     vacío se cuenta como `outboxEmpty` y aplica una pausa corta de 5 ms para no quedar en busy-loop.
  4. **Idempotencia**: `claim` + `complete` concurrente sobre una misma clave idempotente por etapa
     (misma huella fija), como `pg-idempotency-replay`; una adquisición y el resto replay.
- Contadores medidos por etapa: `orders`/`issued`, `queries`, `outboxBatches`/`outboxClaimed`/
  `outboxEmpty`, `idempotencyAcquired`/`idempotencyReplayed`. Errores inesperados y conflictos se
  clasifican con la infraestructura común de métricas (en esta mezcla no hay conflictos esperados).
- Sanity funcional después de cada etapa, sin umbrales de latencia ni SLO: falla ante errores
  inesperados, ante cualquier orden que no haya llegado a factura emitida, si `sales` confirmadas,
  `invoices` emitidas, `next_number` de la serie, obligaciones, posting jobs, mensajes de outbox por
  tema, entregas/done o el uso de líneas no coinciden con las órdenes contabilizadas, si la clave
  idempotente repetida no produjo exactamente una adquisición y un registro completado, o si la
  página CQRS de facturas emitidas no coincide con lo esperado. El bench solo termina con código
  distinto de 0 por errores funcionales o fallas de sanity.

## Métricas y reporte

- **Warmup separado**: cada caso ejecuta su warmup antes de la medición; las llamadas/tiempo/errores
  de warmup se reportan aparte y no entran en percentiles ni ops/s medidos. En escenarios PostgreSQL
  el warmup es al menos la cantidad de workers para abrir conexiones del pool.
- **ops/s**: llamadas terminadas divididas por el tiempo medido de la corrida del caso; el agregado del
  escenario suma sus casos secuenciales. En `pg-outbox-claim` la fila de caso informa además
  `claimed`/`batches`/`empty` como contadores (cada llamada medida es un claim+ack de lote).
- **p50/p95/p99**: latencias exactas por llamada con `process.hrtime.bigint()` (ms), ordenadas y
  tomadas por rango más cercano sobre las muestras reales; no se aproximan con histogramas.
- **Errores/conflictos y contención**: se reportan conteos y tasas (`err%`, `conflict%`),
  muestras con espera de locks y pico de sesiones/locks esperando. No hay reintentos automáticos en
  los escenarios; los lotes vacíos de outbox se cuentan como `empty`. En `pg-source-consumption`,
  `InvoiceSourceQuantityExceededError` es un conflicto esperado (el cupo es menor a los intentos) y
  se verifica la cantidad exacta; cualquier otro error es fallo funcional.
- **Contención PostgreSQL**: muestreo cada 25 ms sobre `pg_stat_activity` (`wait_event_type='Lock'`) y
  `pg_locks` no concedidos para la base del bench, con muestras, muestras con espera, pico de sesiones
  esperando y pico de locks no concedidos. Es un muestreo, no tiempo acumulado exacto.
- **Memoria**: RSS y `heapUsed` del proceso antes/después de cada repetición, y pico `maxRSS` del
  proceso. `total ms` incluye setup/siembra + warmup + medición de la repetición; `medido ms` solo la
  sección cronometrada.
- **Entorno**: CPU/modelo y cantidad, RAM total, versión de Node, versión de PostgreSQL y settings
  efectivos, fecha UTC, commit corto y rama de git con fallback `unknown`, perfil, semilla y flags.
- **Pool por repetición**: `max = max(workers configurados, query concurrency) + 2`; con la rampa de
  estrés por defecto (`4/8/16/32`) el pool es 34 y cubre a todos los workers concurrentes de la etapa.
- **Memoria y contención**: el estrés usa el mismo reporte de RSS/heap y muestreo de locks de
  PostgreSQL que el resto de escenarios; no se agregan métricas ni dependencias externas.
- **Repeticiones**: 3 por defecto (`stress` 2); se reporta cada repetición y la mediana con rango
  `[mín–máx]` por escenario y por caso. **No hay umbrales, presupuestos ni SLO inventados**; el bench
  solo termina con código distinto de 0 ante errores funcionales inesperados o fallas de sanity
  (efectos duplicados, cupos mal consumidos, conteos inconsistentes), nunca por latencia.

## Cómo correr un resultado real

Construir el workspace y correr el perfil deseado sin `--no-write`; el reporte Markdown real queda en
`results/<fecha-utc>-<commit>.md` con entorno, flags, métricas y fallas de esa corrida:

```bash
pnpm install
pnpm build
pnpm --filter @pazos-dev/billing-bench run bench -- --profile=full
pnpm --filter @pazos-dev/billing-bench run bench -- --profile=stress
```

Para verificar rápido el estrés o comparar una rampa puntual se pueden acotar `--workers`,
`--stress-seconds` y `--runs`; usar `--no-write` si no se quiere escribir reporte. No editar fechas,
commits ni resultados a mano: el entorno observado se informa en el archivo generado.

## Límites

- **Integraciones externas solo por contrato/fake**: Billing no importa ni ejecuta Inventory,
  Contabilidad, Treasury, Valuation, Warranty ni DGI/CFE. El bench mide el cálculo del core y los
  efectos durables/outbox del adaptador PostgreSQL; los puertos externos se verifican en las suites de
  contrato con dobles funcionales, no acá. No se declara integración real con esos motores ni
  adaptador fiscal.
- **Un solo proceso/máquina**: no hay red real, hosts separados ni varios procesos; lo medido es el
  costo del core y del adaptador contra PostgreSQL local. El clúster descartable usa settings no
  durables heredados del bootstrap de tests; si se usa `BILLING_BENCH_DATABASE_URL`, vale lo que
  informe el propio reporte.
- **Sin optimizaciones de producción**: el bench no crea índices adicionales, cachés ni cambios de
  esquema; mide el esquema y el código del repositorio tal cual. `pg-queries` usa el índice
  `(company_id, id)` existente y filtra por columnas adicionales, a propósito.
- **No prueba garantías de seguridad**: aislamiento RLS, concurrencia e idempotencia se verifican en
  las suites de T5.2–T5.14; el bench reporta errores/conflictos observados y sanity de efectos, no
  reemplaza esos tests.
- **Sin presupuesto de CI**: no hay gates de performance ni corrida dentro de `pnpm check`.
- **Cobertura no medida**: base durable real, integraciones multi-motor, adaptadores fiscales reales y
  presupuestos de producción quedan fuera de T5.15. El estrés es de un proceso, bucle cerrado por
  duración sobre PostgreSQL real efímero o `BILLING_BENCH_DATABASE_URL`, sin umbrales de SLO ni
  validación de integraciones externas; si el clúster descartable usa settings no durables, sus
  cifras no presupuestan producción.

## Última corrida real

Ver el archivo real en `results/` (fecha UTC + commit). El reporte incluye todos los números crudos,
entorno, parámetros y cualquier falla de sanity de esa corrida de esta máquina.
