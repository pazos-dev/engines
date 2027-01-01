# Benchmarks de WorkOrder

Paquete privado `@pazos-dev/workorder-bench`: escrituras y lecturas de órdenes sobre PostgreSQL real
con órdenes chicas y grandes (T9.19). No corre con `pnpm check`; se ejecuta a mano. No agrega
dependencias externas: usa `pg` y los paquetes del workspace.

```bash
pnpm install
pnpm --filter "@pazos-dev/workorder-postgres..." run build
TMPDIR=/var/tmp pnpm --filter @pazos-dev/workorder-bench run bench
pnpm --filter @pazos-dev/workorder-bench run bench -- --profile=quick --no-write
```

Necesita `initdb` y `pg_ctl` en el `PATH`, y `pg_walinspect` (contrib). Levanta un clúster
descartable en `tmpdir` y lo borra al terminar; no lee `DATABASE_URL` ni acepta una URL externa.
Usar un `TMPDIR` en disco: sobre `tmpfs` el `fsync` no cuesta nada.

| Flag | Qué hace | `full` | `quick` |
| --- | --- | --- | --- |
| `--profile=full\|quick` | perfil (defecto `full`) | | |
| `--sizes=a,b` | líneas por orden | `5,100,500` | `5,100` |
| `--samples=N` | llamadas medidas por caso | `100` | `10` |
| `--warmup=N` | llamadas previas sin medir | `5` | `2` |
| `--runs=N` | repeticiones, cada una con base nueva | `3` | `1` |
| `--writers=a,b` | escritores concurrentes | `4,16` | `4` |
| `--durability=durable\|experimental` | `fsync`, `synchronous_commit`, `full_page_writes` | `durable` | `durable` |
| `--no-write` | no escribe `results/<fecha>-<commit>-<tamaños>.md` | | |

El perfil `full` completo puede tardar cerca de media hora; se puede partir por tamaño
(`--sizes=5,100` y `--sizes=500`), que deja un archivo por corrida.

## Qué mide

- Cada orden es interna, con una entrada, una salida y N líneas (2 pasos, 1 responsable y 1 material
  previsto cada una). Los datos son deterministas, sin semilla. La primera orden de cada tipo se
  escribe con el adaptador y el resto se clona por SQL.
- `getOrder`, `listOrders` (página de 20), `assignLine` (cambia una línea), `reschedule` (cambia la
  cabecera), `addNote`, `startTimer` y `closeOrder` (orden con todas las líneas `done`), en serie por
  la API pública.
- Cada caso, incluidos los de contención, corre sobre una base nueva, sembrada y con
  `vacuum analyze`: no hereda escrituras ni historial de otro. Dentro de un caso sí se acumulan: las
  llamadas (`warmup` + `samples`) de cada mutación rotan sobre 50 órdenes (en `full`, unas dos por
  orden, cada `reschedule` con su fila de reprogramación), cada cierre usa una orden sin cerrar y en
  contención sobre la misma orden todas las escrituras caen en ella.
- Filas escritas por `pg_stat_user_tables`, WAL por LSN y `pg_walinspect`, y el tiempo de cada
  sentencia envolviendo el pool, sin tocar el adaptador.
- Contención: `assignLine` de 4 y 16 escritores sobre la misma orden o una por escritor, releyendo y
  reintentando ante una revisión vencida.

## Límites

Un solo equipo, cliente y servidor locales, `autovacuum` apagado (no se mide el costo de limpiar las
tuplas muertas ni el inflado a largo plazo). Las órdenes se siembran sin cierres, entregas,
reingresos, reprogramaciones, notas ni historial. El WAL describe una secuencia corta sobre datos
recién sembrados: no dice cuánto cuesta una operación después de muchas escrituras previas. No hay umbrales ni SLO.

## Resultados y recomendación

Corridas en `results/`: `2027-01-01-6e3225a-5-100.md` (3 repeticiones) y
`2027-01-01-6e3225a-500.md` (2 repeticiones), en un equipo de escritorio **no ocioso** (carga media
observada entre 2 y 8). En 5 y 100 líneas las latencias varían mucho entre repeticiones (ver los
rangos); filas y WAL casi no varían.

`assignLine`, que cambia una sola línea:

| líneas | p50 ms | operación, media ms | upsert de hijas, media ms | filas escritas | WAL total / en tablas hijas | leer la orden, % acumulado |
| --- | --- | --- | --- | --- | --- | --- |
| 5 | 15,9 | 16,1 | 2,22 | 11 | 6,3 kB / 3,5 kB (55 %) | 35 % |
| 100 | 37,4 | 38,7 | 6,30 | 106 | 47 kB / 42 kB (89 %) | 46 % |
| 500 | 121 | 122 | 21,9 | 506 | 216 kB / 203 kB (94 %) | 52 % |

El upsert es la media del tiempo de sus sentencias visto desde el cliente. No incluye serializar las
filas en Node, que no se midió aparte.

**Recomendación: vale la pena optimizarlo si se esperan órdenes grandes con cambios frecuentes, con
prioridad media; con órdenes chicas no.**

- A favor: con 500 líneas, cambiar una reescribe unas 500 filas y casi todo el WAL de esa operación
  sale de las tablas hijas. Las actualizaciones dejan además tuplas muertas, cuyo costo no se midió.
- En contra: leer la orden completa pesa más que el SQL del upsert (52 % contra 18 % del tiempo
  acumulado con 500 líneas). `addNote` y `startTimer` no guardan la orden y no escriben filas hijas.
  `listOrders` de 20 órdenes de 500 líneas tarda unos 625 ms sin escribir filas.
- Contención: cada comando bloquea la orden (`FOR NO KEY UPDATE`) antes de comparar
  `expectedRevision`, así que sobre una misma orden los escritores esperan el bloqueo y, si al
  obtenerlo la revisión quedó vencida, releen y reintentan. Con 16 escritores hay unos 14 conflictos
  por operación y colas muy largas (p99 de unos 129 s con 500 líneas, en un lazo cerrado artificial).
  El bench no separa cuánto de esa cola es espera del bloqueo y cuánto reintentos, ni cuánto
  cambiaría con un upsert más barato. Sobre órdenes distintas no hay conflictos de revisión.
- Cuánto se ganaría **no está medido**. Una opción es escribir solo las partes que cambiaron respecto
  de la orden leída; un `on conflict ... do update ... where ... is distinct from` es más chico, pero
  sigue enviando todas las filas y bloqueando las que coinciden. Conviene repetir este bench con el
  cambio.
