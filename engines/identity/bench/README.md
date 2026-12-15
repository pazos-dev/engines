# Benchmarks de identity

Carpeta `bench/`: paquete privado del workspace `identity-bench`, fuera de `packages/`, que mide el
motor de identidad en tres caminos separados y en un cuarto para la criptografía:

- **`core`** — `createIdentityEngine` con puertos funcionales en memoria y hasher/tokens baratos. Mide
  el costo del core (dominio, casos de uso, validaciones, agregados) sin PostgreSQL ni scrypt.
- **`postgres`** — el mismo engine y los mismos casos de uso contra PostgreSQL real con los
  repositorios, unidades de trabajo, auditoría e idempotencia de `@pazos-dev/identity-postgres`, pero
  con hasher y tokens baratos. Aísla el costo del adaptador y de las consultas.
- **`full`** — core + PostgreSQL + `ScryptPasswordHasher` y `CryptoTokenGenerator` reales de
  `@pazos-dev/identity-node`. Es la integración completa, con el costo criptográfico adentro.
- **`crypto`** — mide aparte `ScryptPasswordHasher` (`hash`, `verify`, `verify` contra `decoyHash`) y
  `CryptoTokenGenerator` (`issue`, `hash`) con parámetros reales.

Las operaciones pedidas en S17 están cubiertas en los tres caminos: `register`, `login`,
`validate-session` (valida contexto de compañía con la lectura agregada de permisos efectivos),
`refresh`, `effective-permissions`, `create-company`, `add-member`, `assign-role`, `invite-member`,
`accept-invitation`, `seat-calculation` (`readCompanySeats` con los puertos de conteo) y
`revoke-session`. `--weights` reparte las llamadas entre las operaciones elegidas, igual que en el
bench de inventario.

## Puesta en marcha

El bench importa los paquetes del workspace por sus `exports`, que apuntan a `dist/`. Antes de
correrlo hay que construir:

```bash
pnpm install
pnpm build
```

No trae Docker ni migraciones propias: los modos `postgres` y `full` crean su **propia base
descartable** en el servidor configurado, le aplican `createSchema` + `migrateSchema` del adaptador,
siembran con SQL por lotes (o con las factories del dominio en `core`) y la borran con
`DROP DATABASE ... WITH (FORCE)` en `finally`, pase lo que pase. El nombre es
`identity_bench_<pid>_<hex>`; no se reutiliza ninguna base entre corridas y no se toca la base de los
contratos. La URL del servidor se toma de:

1. `IDENTITY_BENCH_DATABASE_URL`, o
2. `IDENTITY_TEST_DATABASE_URL`, o
3. `postgres://postgres@127.0.0.1:5432/postgres` por defecto.

La variable apunta a **una base administrativa del servidor** (como en las pruebas del adaptador): el
bench usa esa conexión sólo para `CREATE DATABASE` / `DROP DATABASE` y se conecta a la base
descartable con la URL derivada. Si el servidor no responde, el modo PostgreSQL falla en voz alta.

Las corridas medidas de este README usaron el PostgreSQL 18.6 local con **durabilidad por defecto**
(`fsync=on`, `synchronous_commit=on`). El runner imprime los valores efectivos del servidor y, si
encuentra `fsync=off` o `synchronous_commit=off`, los etiqueta como `NO DURABLE: no usar como
evidencia de produccion`. No se usaron configuraciones no durables en ninguna cifra de abajo.

## Datos sembrados

El plan de siembra es determinístico a partir de `--seed` (default `identity-bench`): mismos ids,
correos, slugs y tokens en cada corrida.

- **`--users=N`** — usuarios activos con credencial, repartidos entre las compañías (`--shape=spread`)
  o todos en una sola (`--shape=single`). El usuario `i` pertenece a la compañía `i % companies`; los
  primeros `companies` usuarios son los owners de cada compañía, con rol `Owner`. El resto tiene rol
  `Member`. Cada compañía nace con los roles `Owner`, `Admin` y `Member` (plantilla del host).
- **`--companies=N`** — cantidad de compañías. Con `--shape=single` se fuerza 1.
- **`--spares=N`** — usuarios sin compañía para `add-member` (default `min(users, 1000)`).
- **`--invitations=N`** — invitaciones pendientes con token sembrado para `accept-invitation` (default
  `min(users, 1000)`). Cada aceptación consume una; el bench falla en voz alta si la corrida pide más
  de las sembradas.
- **`--revocations=N`** — sesiones vivas sembradas para `revoke-session` (default
  `min(users, 1000)`). Cada revocación consume una.
- **Sesiones de `validate-session` y `refresh`** — hasta `min(users, 10000)` sesiones vivas por tipo,
  con tokens sembrados. `refresh` usa un préstamo por objetivo para que dos trabajadores no roten el
  mismo token a la vez; el pool se reutiliza rotando el token vigente.
- **Catálogo** — trece claves representativas de inventory, contability e identity; `Owner` tiene
  todas, `Admin` todas menos `identity.settings.write`, `Member` seis claves.
- **Cupo** — `SeatLimitReader` devuelve `100000000` en los tres modos: el plan es del host y no se
  mide acá.
- **Política de sesiones concurrentes** — `maxActiveSessionsPerUser: 1_000_000` para que un login de
  una persona no revoque las sesiones sembradas como objetivos de `validate-session`, `refresh` o
  `revoke-session`. La política de sesiones vivas concurrentes se prueba en la suite del motor, no se
  benchmarkea en esta tarea.
- En `full`, el hash scrypt de la contraseña sembrada se calcula **una vez** con
  `ScryptPasswordHasher` y se reutiliza en las credenciales sembradas para que el setup no pague N
  derivaciones; `register` y `login` sí ejecutan scrypt real por llamada.

## Flags

`--help` los imprime. Defaults entre paréntesis.

| Flag | Qué hace | Defecto |
| --- | --- | --- |
| `--users=N` | usuarios sembrados | `1000` |
| `--companies=N` | compañías sembradas (con `--shape=single` se fuerza 1) | `10` |
| `--shape=spread\|single` | usuarios repartidos o todos en una compañía | `spread` |
| `--spares=N` | usuarios sin compañía para `add-member` | `min(users, 1000)` |
| `--invitations=N` | invitaciones pendientes sembradas para aceptar | `min(users, 1000)` |
| `--revocations=N` | sesiones sembradas para revocar | `min(users, 1000)` |
| `--concurrency=N` | trabajadores en vuelo por instancia | `1` |
| `--instances=N` | instancias del backend, cada una con su pool y su engine | `1` |
| `--duration=N` | segundos de carga; `0` lo desactiva | `0` |
| `--iterations=N` | total de llamadas; `0` lo desactiva | `100` |
| `--ops=a,b` | operaciones separadas por coma | todas |
| `--weights=a:3,b:1` | peso relativo `nombre:peso` | `1` por operación |
| `--seed=TEXT` | prefijo de datos generados | `identity-bench` |

`--iterations` es el total de llamadas de la corrida, repartidas entre las operaciones por la lista
de pesos (igual que `--iterations` en el bench de inventario). Con 12 operaciones y peso 1,
`--iterations=1200` da 100 llamadas por operación. La corrida corta con la primera cota:
`--duration` o `--iterations`. Con `--duration` se pueden agotar los objetivos de un solo uso
(`accept-invitation`, `revoke-session`, `add-member`): el bench lo reporta como error con el mensaje
que dice cuántos objetivos había; no inventa objetivos nuevos.

`--instances=N` arma N engines independientes, cada uno con su propio `Pool` de PostgreSQL y su
propio workload, y reparte los trabajadores entre ellos en el mismo proceso. Es la forma de medir
"varias instancias del backend (separate pools/runners)" sin infraestructura extra; **no** son
procesos separados ni hosts separados y así se documenta en la salida (`instancias: N`). El modo
`core` con más de una instancia usa memorias independientes, no compartidas.

## Driver y métricas

- `--concurrency` trabajadores por instancia; cada uno espera su llamada antes de pedir la siguiente.
  El número de llamada que recibe cada operación (`opIndex`) es único por operación en toda la
  corrida, así dos instancias o trabajadores no pisan el mismo objetivo de un solo uso.
- Calentamiento: una llamada a cada operación de lectura pedida (`validate-session`,
  `effective-permissions`, `seat-calculation`) por instancia. Las operaciones con estado no se
  calientan para no consumir sus objetivos sembrados.
- La latencia se mide con `process.hrtime.bigint()` por llamada, en milisegundos; `p50`, `p95`, `p99`
  y `p999` son por rango más cercano (el valor de una llamada real, sin interpolar).
- **ops/s**: llamadas terminadas divididas por el tiempo medido; la fila `total` es el throughput
  agregado.
- **err%**: proporción de llamadas rechazadas por operación y en total. Si hay errores, se imprime la
  primera excepción de cada operación. Un bench con errores mide fallas; se reporta igual.
- **q/op**: promedio de consultas SQL por llamada. Se cuenta con `AsyncLocalStorage` envolviendo
  `client.query` de cada `Pool`, así la atribución es correcta aunque haya concurrencia. El
  composition root de PostgreSQL incluye `PgAuditWriter` y `PgIdempotencyStore`, así que las
  consultas de auditoría e idempotencia cuentan. En `core` no hay SQL (`0.00`).
- **cpu**: `process.cpuUsage()` antes y después; se informa usuario, sistema y el porcentaje respecto
  de **un núcleo** (puede superar 100 % con concurrencia).
- **memoria**: RSS del proceso antes y después y `maxRSS` del proceso (`process.resourceUsage()`).
- **conexiones**: suma de `pool.totalCount` (abiertas) contra la suma de `pool.options.max` de cada
  instancia (el pool se abre con `--concurrency + 2`).
- **espera por bloqueos**: muestreo cada 50 ms desde una conexión monitora sobre `pg_locks` (locks no
  concedidos) y `pg_stat_activity` (`wait_event_type = 'Lock'`) filtrado por la base del bench. Se
  informa cantidad de muestras, cuántas vieron espera y el máximo observado. Es un muestreo, no el
  tiempo total de espera acumulado.
- **almacenamiento**: `pg_database_size(current_database())` después de sembrar (línea base) y al
  terminar la carga; se informa el tamaño sembrado, el final y el delta en KB.

## Resultados medidos (2026-12-15)

Máquina de las corridas: 8 vCPU Intel i5-1035G1 a 1.00 GHz, 11.2 GB de RAM, Node v26.13.0, pnpm
12.19.0, PostgreSQL 18.6 local con `fsync=on` y `synchronous_commit=on` (durables). Las cifras de abajo
son las salidas crudas de esas corridas; no son estimaciones. Los escenarios de 100.000 y 1.000.000 de
usuarios **no se corrieron en esta máquina** y no aparecen como medidos.

### `core` — 1.000 usuarios, 10 compañías, concurrencia 5

```bash
pnpm --filter identity-bench run core -- --users=1000 --companies=10 --iterations=1200 --concurrency=5
```

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1         100       259.6      0.00      0.387      1.147      1.823      6.654      0.00
                 login      1         100       259.6      0.00      1.838      4.057      5.052     16.079      0.00
      validate-session      1         100       259.6      0.00      1.603      3.108      4.404     13.290      0.00
               refresh      1         100       259.6      0.00      1.371      2.774      4.260      7.154      0.00
 effective-permissions      1         100       259.6      0.00      0.241      0.581      0.793      3.730      0.00
        create-company      1         100       259.6      0.00      0.320      0.825      1.456     10.605      0.00
            add-member      1         100       259.6      0.00      0.653      3.168     11.549     16.913      0.00
           assign-role      1         100       259.6      0.00      0.477      1.456      3.120     19.523      0.00
         invite-member      1         100       259.6      0.00      2.949      5.641      7.598     16.429      0.00
     accept-invitation      1         100       259.6      0.00      4.219      8.092      9.908     20.408      0.00
      seat-calculation      1         100       259.6      0.00      0.696      1.259      1.548      1.727      0.00
        revoke-session      1         100       259.6      0.00      0.830      1.752      2.743      5.535      0.00
                 total     12        1200      3114.8      0.00      0.987      4.425      8.092     19.523      0.00

medido: 0.39 s  latencia en ms; percentiles sobre las llamadas que terminaron; q/op es el promedio de consultas SQL por llamada (0.00 en core)

cpu: 0.47 s usuario + 0.02 s sistema = 126.3 % de un nucleo
memoria: RSS 94.7 MB -> 115.9 MB, pico del proceso 115.9 MB
```

### `core` — 10.000 usuarios, 10 compañías, concurrencia 5

```bash
pnpm --filter identity-bench run core -- --users=10000 --companies=10 --iterations=1200 --concurrency=5
```

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1         100        60.9      0.00      0.667      4.739      5.375      6.558      0.00
                 login      1         100        60.9      0.00     10.035     12.990     20.778     31.271      0.00
      validate-session      1         100        60.9      0.00      9.741     12.032     20.232     28.199      0.00
               refresh      1         100        60.9      0.00      9.327     11.178     17.078     19.550      0.00
 effective-permissions      1         100        60.9      0.00      0.281      0.649      0.923      3.643      0.00
        create-company      1         100        60.9      0.00      0.349      0.806      1.801     25.884      0.00
            add-member      1         100        60.9      0.00      1.083     15.639     27.968     36.930      0.00
           assign-role      1         100        60.9      0.00      0.722      5.342      6.643     51.267      0.00
         invite-member      1         100        60.9      0.00     14.970     18.584     27.150     37.156      0.00
     accept-invitation      1         100        60.9      0.00     20.143     25.274     33.138     47.684      0.00
      seat-calculation      1         100        60.9      0.00      4.347      5.205      7.666      7.828      0.00
        revoke-session      1         100        60.9      0.00      4.497      5.499      9.258      9.698      0.00
                 total     12        1200       730.7      0.00      4.600     20.157     25.470     47.684      0.00

medido: 1.64 s  latencia en ms; percentiles sobre las llamadas que terminaron; q/op es el promedio de consultas SQL por llamada (0.00 en core)

cpu: 1.76 s usuario + 0.03 s sistema = 108.8 % de un nucleo
memoria: RSS 196.7 MB -> 228.7 MB, pico del proceso 228.7 MB
```

En `core` la caída de 10.000 usuarios viene de los puertos en memoria que recorren colecciones para
`countOccupied`, `countPendingByCompany`, `listActiveByUser` y `findPendingByEmail`; no es el costo
del dominio ni de los casos de uso.

### `postgres` — 1.000 usuarios, 10 compañías, concurrencia 5

```bash
pnpm --filter identity-bench run postgres -- --users=1000 --companies=10 --iterations=1200 --concurrency=5
```

Corrida medida el 2026-12-15 (re-medición tras T26; ver «Observación de deadlock»):

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1         100        30.1      0.00      6.411     10.172     12.500     36.882      6.00
                 login      1         100        30.1      0.00     13.054     18.907     28.495     40.643     15.00
      validate-session      1         100        30.1      0.00      3.965      5.313      9.565     32.941      4.00
               refresh      1         100        30.1      0.00      9.300     12.401     17.621     31.219      3.00
 effective-permissions      1         100        30.1      0.00      2.181      3.109      4.119     21.592      1.00
        create-company      1         100        30.1      0.00     16.615     23.956     35.723     49.270     16.00
            add-member      1         100        30.1      0.00     15.217     36.620     43.119     64.917     15.00
           assign-role      1         100        30.1      0.00     14.764     30.677     33.690     55.981     14.00
         invite-member      1         100        30.1      0.00     24.220     39.174     43.052     81.204     14.00
     accept-invitation      1         100        30.1      0.00     35.371     47.910     54.391    104.054     21.00
      seat-calculation      1         100        30.1      0.00      1.424      1.973      3.730      4.625      2.00
        revoke-session      1         100        30.1      0.00     10.765     14.922     17.028     18.758      6.00
                 total     12        1200       361.2      0.00     11.709     36.312     46.676     81.204      9.75

medido: 3.32 s  latencia en ms; percentiles sobre las llamadas que terminaron; q/op es el promedio de consultas SQL por llamada (0.00 en core)

cpu: 2.18 s usuario + 0.44 s sistema = 79.0 % de un nucleo
memoria: RSS 98.6 MB -> 133.2 MB, pico del proceso 133.6 MB
postgres: PostgreSQL 18.6  fsync=on  synchronous_commit=on  (durable por defecto)
criptografia: hasher y tokens baratos (sin scrypt real)
conexiones: 5 abiertas de 7 maximas (5 idle, 0 esperando al terminar)
espera por bloqueos (muestreo cada 50 ms): 66 muestras, 48 con espera, max 2 locks y 3 sesiones esperando
almacenamiento: 12.36 MB sembrados -> 14.32 MB (+2008.0 KB durante la carga)
```

### `postgres` — 10.000 usuarios, 10 compañías, concurrencia 5

```bash
pnpm --filter identity-bench run postgres -- --users=10000 --companies=10 --iterations=1200 --concurrency=5
```

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1         100        24.7      0.00      6.201      9.362     10.971     33.265      6.00
                 login      1         100        24.7      0.00     13.093     17.602     22.527     41.347     15.00
      validate-session      1         100        24.7      0.00      4.443      5.979      8.742     33.402      4.00
               refresh      1         100        24.7      0.00     27.840     35.123     48.188     48.536      3.00
 effective-permissions      1         100        24.7      0.00      2.410      3.095      3.491     18.416      1.00
        create-company      1         100        24.7      0.00     15.988     22.757     43.569     46.225     16.00
            add-member      1         100        24.7      0.00     15.782     33.923     59.057     60.868     15.00
           assign-role      1         100        24.7      0.00     13.761     22.879     31.433     34.835     14.00
         invite-member      1         100        24.7      0.00     22.922     32.050     42.217     76.644     14.00
     accept-invitation      1         100        24.7      0.00     37.359     50.980     56.405     98.271     21.00
      seat-calculation      1         100        24.7      0.00      1.926      2.433      4.334      9.990      2.00
        revoke-session      1         100        24.7      0.00     28.747     34.424     42.505     57.320      6.00
                 total     12        1200       296.3      0.00     14.727     38.443     48.188     76.644      9.75

medido: 4.05 s  latencia en ms; percentiles sobre las llamadas que terminaron; q/op es el promedio de consultas SQL por llamada (0.00 en core)

cpu: 2.38 s usuario + 0.45 s sistema = 70.0 % de un nucleo
memoria: RSS 182.5 MB -> 190.6 MB, pico del proceso 190.6 MB
postgres: PostgreSQL 18.6  fsync=on  synchronous_commit=on  (durable por defecto)
criptografia: hasher y tokens baratos (sin scrypt real)
conexiones: 5 abiertas de 7 maximas (5 idle, 0 esperando al terminar)
espera por bloqueos (muestreo cada 50 ms): 81 muestras, 53 con espera, max 1 locks y 2 sesiones esperando
almacenamiento: 28.63 MB sembrados -> 30.65 MB (+2072.0 KB durante la carga)
```

### `full` — 1.000 usuarios, 10 compañías, concurrencia 2, criptografía real

```bash
pnpm --filter identity-bench run full -- --users=1000 --companies=10 --iterations=120 --concurrency=2
```

Cada operación tiene 10 llamadas; `register` y `login` pagan scrypt real (~230-260 ms por llamada):

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1          10         3.2      0.00    252.726    277.562    277.562    277.562      6.00
                 login      1          10         3.2      0.00    254.263    273.960    273.960    273.960     15.00
      validate-session      1          10         3.2      0.00      4.264      6.384      6.384      6.384      4.00
               refresh      1          10         3.2      0.00      5.736      8.941      8.941      8.941      3.00
 effective-permissions      1          10         3.2      0.00      2.411      3.279      3.279      3.279      1.00
        create-company      1          10         3.2      0.00     16.768     25.246     25.246     25.246     16.00
            add-member      1          10         3.2      0.00     12.937     25.621     25.621     25.621     15.00
           assign-role      1          10         3.2      0.00     11.272     19.965     19.965     19.965     14.00
         invite-member      1          10         3.2      0.00     20.722     34.395     34.395     34.395     14.00
     accept-invitation      1          10         3.2      0.00     26.667     40.662     40.662     40.662     21.00
      seat-calculation      1          10         3.2      0.00      1.579      2.645      2.645      2.645      2.00
        revoke-session      1          10         3.2      0.00      6.815     10.698     10.698     10.698      6.00
                 total     12         120        38.1      0.00     12.026    255.340    273.960    277.562      9.75

medido: 3.15 s  latencia en ms; percentiles sobre las llamadas que terminaron; q/op es el promedio de consultas SQL por llamada (0.00 en core)

cpu: 4.76 s usuario + 0.51 s sistema = 167.4 % de un nucleo
memoria: RSS 101.3 MB -> 110.1 MB, pico del proceso 173.9 MB
postgres: PostgreSQL 18.6  fsync=on  synchronous_commit=on  (durable por defecto)
criptografia: ScryptPasswordHasher (default N=32768,r=8,p=1, maxConcurrency=4) + CryptoTokenGenerator reales
conexiones: 2 abiertas de 4 maximas (2 idle, 0 esperando al terminar)
espera por bloqueos (muestreo cada 50 ms): 63 muestras, 5 con espera, max 0 locks y 1 sesiones esperando
almacenamiento: 12.08 MB sembrados -> 12.38 MB (+304.0 KB durante la carga)
```

### `crypto` — costo de las operaciones criptográficas

```bash
pnpm --filter identity-bench run crypto
```

```
scrypt parametros: N=32768 r=8 p=1 keyLength=64 maxConcurrency=4  scrypt-iteraciones=5  token-iteraciones=20000  fecha=2026-12-15T10:05:15.612Z

                                 tarea   llamadas         ops/s         p50         p95         p99
--------------------------------------  ---------  ------------  ----------  ----------  ----------
                           scrypt hash          5           4.1     246.956     254.678     254.678
                         scrypt verify          5           4.2     237.564     239.576     239.576
            scrypt verify contra decoy          5           4.6     218.704     245.126     245.126
token issue (CSPRNG 256 bits + sha256)     20.000       95123.4       0.008       0.013       0.025
                   token hash (sha256)     20.000      311634.3       0.002       0.003       0.005

medido: 4.53 s  latencia en ms
cpu: 4.23 s usuario + 0.37 s sistema = 101.4 % de un nucleo
memoria: RSS 68.6 MB -> 78.9 MB, pico del proceso 100.8 MB
```

### Observación de deadlock en la primera corrida mixta de PostgreSQL 1k

La primera corrida `postgres --users=1000 --companies=10 --iterations=1200 --concurrency=5` terminó
con **1 error de login** (0,08 % del total, `err%` 1,00 en `login`), con esta primera excepción:

```
errores de login: 1 — primera: the database failed with transient SQLSTATE 40P01: deadlock detected
```

Las dos corridas posteriores con el mismo comando (la de 1k transcripta arriba y la de 10k) terminaron
con cero errores. El deadlock es una observación real de la carga mixta concurrente (login toma
`FOR UPDATE` sobre el usuario y las operaciones de compañía toman el lock de compañía en otro orden,
con las escrituras de auditoría tocando ambas filas); no se corrigió acá porque el alcance de T17 es el
bench y el código del core/adaptador está fuera de las superficies de edición. No está escondido: el
driver reporta la tasa de errores y la primera excepción de cada operación.

### Corrección del deadlock (T22)

Corregido en T22 (S11, S13, S18). La causa era la fuerza del lock, no el orden: login toma la fila
de `user` y las mutaciones de compañía toman la de `company`, y la auditoría aceptada dentro de la
transacción inserta en `security_audit` con FKs a ambas filas. Esa inserción pide `FOR KEY SHARE`
sobre la fila referenciada cuando no cambia claves; con `FOR UPDATE` en las dos unidades de trabajo,
el login (usuario → pide compañía) y la mutación (compañía → pide usuario) formaban el ciclo
usuario → compañía vs compañía → usuario y PostgreSQL abortaba uno con SQLSTATE 40P01.

Las dos sentencias de serialización pasaron de `FOR UPDATE` a `FOR NO KEY UPDATE`
(`COMPANY_LOCK_SQL` y `USER_LOCK_SQL` en `packages/postgres/src/pg/`). Según la matriz de locks de
PostgreSQL, `FOR NO KEY UPDATE` sigue en conflicto con `FOR NO KEY UPDATE` y `FOR UPDATE` —dos
escritores de la misma compañía o del mismo usuario se siguen serializando— pero es compatible con
`FOR KEY SHARE`, así que la FK de auditoría deja de cerrar el ciclo. Ninguno de esos flujos modifica
la columna clave (`id`); el orden documentado compañía → usuario → sesión/credencial/challenge no
cambió.

Reproducción y verificación (`packages/postgres/tests/lock-strength.test.mjs`): antes del arreglo,
el test determinístico que toma el lock de usuario y el de compañía antes de insertar la auditoría
de cada lado fallaba con 40P01 (y la prueba mixta de login + `RenameCompany` con auditoría dentro de
la transacción falló con 3 deadlocks en la primera ronda); con el arreglo pasan los dos, junto con
las pruebas de serialización escritor-escritor de compañía y usuario.

Corridas posteriores al arreglo con el mismo comando
(`node engines/identity/bench/scripts/postgres.mjs --users=1000 --companies=10 --iterations=1200 --concurrency=5`):
cuatro corridas secuenciales terminaron con **1.200/1.200 llamadas OK** (`err%` 0,00 en total y en
`login`, 100/100 por operación), con total 372,7, 375,3, 385,3 y 386,2 ops/s y 0 errores de
SQLSTATE 40P01.

### Cómo leer estos números

- `q/op` muestra las consultas del adaptador medidas con la carga real: por ejemplo `effective-permissions`
  hace 1 consulta (la proyección agregada de S12), `validate-session` 4 (sesión, usuario, compañía y
  lectura agregada de permisos), `seat-calculation` 2 (conteo de membresías y de invitaciones
  pendientes) y las mutaciones con bloqueo de compañía incluyen la transacción, el
  `FOR NO KEY UPDATE`, las lecturas de cupo y las escrituras de auditoría.
- La diferencia entre `core` y `postgres` con el mismo seed y la misma carga mixta es el costo del
  adaptador y de PostgreSQL: en 1k, ~3.115 ops/s agregadas en memoria contra ~361 ops/s por
  PostgreSQL con 5 conexiones y durabilidad real.
- `refresh` en el seed de 10k midió p50 27,84 ms contra 9,3 ms en 1k en esta máquina; la corrida no
  tuvo errores y no se investigó como regresión en T17 (el bench reporta el número crudo).
- La criptografía domina `register` y `login`: ~235-260 ms de p50 por scrypt con `N=32768, r=8, p=1`
  en esta máquina, contra ~0,1 ms de `register`/login en los modos con hasher barato. El resto de las
  operaciones no paga scrypt.

## Escenarios configurables y cómo escalar

Los mismos comandos escalan por flags; no hay nada fijo en el código:

```bash
# 100.000 usuarios, 1.000 compañías, concurrencia 20 (escenario documentado; no medido en esta máquina)
pnpm --filter identity-bench run postgres -- --users=100000 --companies=1000 --concurrency=20 --iterations=2000

# 1.000.000 de usuarios (escenario documentado; no medido en esta máquina)
pnpm --filter identity-bench run postgres -- --users=1000000 --companies=10000 --concurrency=50 --iterations=5000

# una compañía con muchas membresías
pnpm --filter identity-bench run core -- --shape=single --users=100000 --iterations=1200 --concurrency=10

# muchas compañías con pocas membresías
pnpm --filter identity-bench run postgres -- --shape=spread --users=100000 --companies=20000 --concurrency=10 --iterations=2000

# varias instancias del backend (pools/engines separados en el mismo proceso)
pnpm --filter identity-bench run postgres -- --users=10000 --companies=10 --concurrency=5 --instances=2 --iterations=1200

# carga por tiempo, con pesos por operación
pnpm --filter identity-bench run full -- --users=10000 --duration=30 --concurrency=10 --ops=login,validate-session,effective-permissions --weights=login:1,validate-session:4,effective-permissions:2
```

**Advertencias para 100k/1M** (no medidas acá, no presentadas como resultados):

- El modo `postgres` siembra con SQL por lotes y la base descartable vive en el servidor apuntado; con
  1M de usuarios hay que prever disco, tiempo de siembra y memoria del proceso del bench (el plan de
  siembra mantiene los objetos del seed en memoria). Las sesiones de validación/refresh se siembran
  hasta un tope de 10.000 por tipo para no crecer linealmente con 1M; el login y las lecturas de
  membresías sí usan todos los usuarios.
- `accept-invitation`, `revoke-session` y `add-member` consumen objetivos de un solo uso; para
  corridas largas hay que subir `--invitations`, `--revocations` y `--spares`, o acotar con
  `--iterations`/`--weights`.
- El bench no mide red real ni hosts separados: cliente y PostgreSQL están en la misma máquina y
  `--instances` son pools/engines separados en un mismo proceso. No sirve para presupuestar
  producción sin repetirlo en el entorno real.
- El modo `core` usa puertos en memoria, no PostgreSQL; el modo `postgres` usa hasher/tokens baratos
  para aislar el adaptador; sólo `full` usa la criptografía real.

## Límites

- **No se corrieron** 100.000 ni 1.000.000 de usuarios; tampoco escenarios multi-host ni procesos
  separados. Los números de arriba son sólo de las corridas transcriptas (1k y 10k en core/postgres,
  1k en full, crypto).
- **No hay caché de aplicación**: cada llamada va al puerto/PostgreSQL; no se mide un caché entre
  peticiones porque el motor no lo tiene (S12).
- **El bench no prueba garantías de seguridad**: las invariantes de ownership, anti-escalada,
  aislamiento, carreras y revocación viven en las suites de core/postgres. Acá se mide rendimiento y
  se reportan errores de carga (como el deadlock observado), no se reemplaza la verificación S18.
- **El bench no tiene `test`** y no entra en `pnpm check`; se corre a mano. `pnpm lint` y
  `pnpm format:check` sí lo alcanzan porque `engines/identity/bench` está en `pnpm-workspace.yaml`.
- La siembra de `full` reutiliza un único hash scrypt para todas las credenciales sembradas (artefacto
  de setup); no es una práctica de producción, sólo evita pagar N derivaciones antes de medir.
