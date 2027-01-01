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
  la API pública. Las mutaciones rotan sobre 50 órdenes; cada cierre usa una orden nueva.
- Filas escritas por `pg_stat_user_tables`, WAL por LSN y `pg_walinspect`, y el tiempo de cada
  sentencia envolviendo el pool, sin tocar el adaptador.
- Contención: `assignLine` de 4 y 16 escritores sobre la misma orden o una por escritor, releyendo y
  reintentando ante una revisión vencida.

## Límites

Un solo equipo, cliente y servidor locales, `autovacuum` apagado (no se mide el costo de limpiar las
tuplas muertas ni el inflado a largo plazo). Las órdenes no tienen cierres, entregas, reingresos ni
reprogramaciones previas. No hay umbrales ni SLO.

## Resultados y recomendación

Corridas en `results/`: `2027-01-01-c32bad9-5-100.md` (3 repeticiones) y
`2027-01-01-c32bad9-500.md` (2 repeticiones), en un equipo de escritorio **no ocioso** (carga media
entre 5 y 9 durante las corridas), así que las latencias tienen ruido. Filas y WAL casi no varían
entre repeticiones.

`assignLine`, que cambia una sola línea (medianas):

| líneas | p50 ms | filas escritas | WAL total / en tablas hijas | tiempo en upsert de hijas | tiempo en leer la orden |
| --- | --- | --- | --- | --- | --- |
| 5 | 25,9 | 11 | 6,3 kB / 3,5 kB (55 %) | 15 % | 38 % |
| 100 | 53,6 | 106 | 47 kB / 42 kB (89 %) | 18 % | 45 % |
| 500 | 133 | 506 | 216 kB / 203 kB (94 %) | 18 % | 52 % |

**Recomendación: vale la pena optimizarlo si se esperan órdenes grandes con cambios frecuentes, con
prioridad media; con órdenes chicas no.**

- A favor: con 500 líneas, cambiar una reescribe unas 500 filas y casi todo el WAL sale de las tablas
  hijas. Eso además deja tuplas muertas que `autovacuum` tiene que limpiar (no medido) y es el origen
  probable del WAL de hint bits que paga después `addNote`.
- En contra: no es el cuello de botella de latencia. El upsert es a lo sumo el 18 % del tiempo visto
  como SQL (unos 24 ms de 133 con 500 líneas; la serialización en Node no se separó), y leer la orden
  completa es la mitad. `addNote` y `startTimer` no guardan la orden: su costo con órdenes grandes es
  la lectura. `listOrders` de 20 órdenes de 500 líneas tarda unos 685 ms sin escribir nada.
- La contención sobre una misma orden viene de `expectedRevision` más reintento: con 16 escritores hay
  unos 13 conflictos por operación y colas muy largas (p99 de hasta 170 s con 500 líneas, un lazo
  cerrado artificial). Ahorrar el upsert acortaría cada intento, pero no quita los conflictos. Sobre
  órdenes distintas no hay conflictos.
- Cuánto se ganaría **no está medido**. Una opción es escribir solo las partes que cambiaron respecto
  de la orden leída; un `on conflict ... do update ... where ... is distinct from` es más chico, pero
  sigue enviando y bloqueando todas las filas. Conviene repetir este bench con el cambio.
