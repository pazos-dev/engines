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
              register      1         100       320.5      0.00      0.380      0.737      0.981      6.269      0.00
                 login      1         100       320.5      0.00      1.409      2.639      4.152     15.135      0.00
      validate-session      1         100       320.5      0.00      1.211      2.133      3.767     11.689      0.00
               refresh      1         100       320.5      0.00      1.037      1.929      2.988      8.014      0.00
 effective-permissions      1         100       320.5      0.00      0.249      0.616      1.018      3.420      0.00
        create-company      1         100       320.5      0.00      0.394      0.956      2.353      9.898      0.00
            add-member      1         100       320.5      0.00      0.602      3.157      8.072     12.045      0.00
           assign-role      1         100       320.5      0.00      0.444      1.181      3.260     11.737      0.00
         invite-member      1         100       320.5      0.00      2.220      4.116      5.127     12.270      0.00
     accept-invitation      1         100       320.5      0.00      3.244      6.224      6.875     13.825      0.00
      seat-calculation      1         100       320.5      0.00      0.563      0.979      1.064      3.109      0.00
        revoke-session      1         100       320.5      0.00      0.621      1.056      1.660      2.274      0.00
                 total     12        1200      3846.0      0.00      0.863      3.661      6.349     13.825      0.00

medido: 0.31 s
cpu: 0.37 s usuario + 0.02 s sistema = 125.2 % de un nucleo
memoria: RSS 92.0 MB -> 113.6 MB, pico del proceso 113.6 MB
```

### `core` — 10.000 usuarios, 10 compañías, concurrencia 5

```bash
pnpm --filter identity-bench run core -- --users=10000 --companies=10 --iterations=1200 --concurrency=5
```

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1         100        85.7      0.00      0.672      0.966      1.459      6.382      0.00
                 login      1         100        85.7      0.00      6.513      8.817     12.347     23.826      0.00
      validate-session      1         100        85.7      0.00      6.283      8.592     11.714     20.019      0.00
               refresh      1         100        85.7      0.00      5.987      8.016     10.897     11.886      0.00
 effective-permissions      1         100        85.7      0.00      0.277      0.607      0.912      3.492      0.00
        create-company      1         100        85.7      0.00      0.629      1.072      2.205     18.136      0.00
            add-member      1         100        85.7      0.00      1.127     10.466     17.335     24.593      0.00
           assign-role      1         100        85.7      0.00      0.708      4.136     12.280     23.836      0.00
         invite-member      1         100        85.7      0.00     10.265     13.467     20.630     23.055      0.00
     accept-invitation      1         100        85.7      0.00     14.191     18.830     25.799     28.036      0.00
      seat-calculation      1         100        85.7      0.00      3.234      4.175      6.930     10.914      0.00
        revoke-session      1         100        85.7      0.00      3.181      4.353      6.624     10.760      0.00
                 total     12        1200      1028.5      0.00      3.339     14.225     18.830     25.799      0.00

medido: 1.17 s
cpu: 1.23 s usuario + 0.03 s sistema = 108.2 % de un nucleo
memoria: RSS 198.6 MB -> 230.3 MB, pico del proceso 230.3 MB
```

En `core` la caída de 10.000 usuarios viene de los puertos en memoria que recorren colecciones para
`countOccupied`, `countPendingByCompany`, `listActiveByUser` y `findPendingByEmail`; no es el costo
del dominio ni de los casos de uso.

### `postgres` — 1.000 usuarios, 10 compañías, concurrencia 5

```bash
pnpm --filter identity-bench run postgres -- --users=1000 --companies=10 --iterations=1200 --concurrency=5
```

Corrida medida (la segunda de dos; ver «Observación de deadlock»):

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1         100        29.3      0.00      7.893     10.412     12.645     37.041      6.00
                 login      1         100        29.3      0.00     13.051     17.580     26.190     44.492     14.00
      validate-session      1         100        29.3      0.00      3.932      5.307      7.636     37.962      4.00
               refresh      1         100        29.3      0.00      8.407     11.796     29.880     32.906      3.00
 effective-permissions      1         100        29.3      0.00      2.220      2.851      4.634     15.311      1.00
        create-company      1         100        29.3      0.00     14.278     20.571     25.747     40.241     15.00
            add-member      1         100        29.3      0.00     13.145     30.049     38.033     52.199     13.00
           assign-role      1         100        29.3      0.00     12.575     21.234     24.768     53.456     12.00
         invite-member      1         100        29.3      0.00     18.023     27.624     32.511     87.399     12.00
     accept-invitation      1         100        29.3      0.00     30.711     41.078     50.675    105.501     19.00
      seat-calculation      1         100        29.3      0.00      1.351      1.801      2.529      2.895      2.00
        revoke-session      1         100        29.3      0.00     34.829     43.596     49.156     94.537      3.00
                 total     12        1200       351.7      0.00     12.099     35.963     43.349     94.537      8.67

medido: 3.41 s
cpu: 1.97 s usuario + 0.38 s sistema = 69.1 % de un nucleo
memoria: RSS 99.7 MB -> 131.5 MB, pico del proceso 131.5 MB
postgres: PostgreSQL 18.6  fsync=on  synchronous_commit=on  (durable por defecto)
criptografia: hasher y tokens baratos (sin scrypt real)
conexiones: 5 abiertas de 7 maximas (5 idle, 0 esperando al terminar)
espera por bloqueos (muestreo cada 50 ms): 68 muestras, 67 con espera, max 2 locks y 3 sesiones esperando
almacenamiento: 12.35 MB sembrados -> 14.29 MB (+1992.0 KB durante la carga)
```

### `postgres` — 10.000 usuarios, 10 compañías, concurrencia 5

```bash
pnpm --filter identity-bench run postgres -- --users=10000 --companies=10 --iterations=1200 --concurrency=5
```

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1         100        24.2      0.00      6.464      9.541     17.978     35.534      6.00
                 login      1         100        24.2      0.00     12.591     19.396     23.727     40.373     14.00
      validate-session      1         100        24.2      0.00      4.322      6.636      9.767     31.065      4.00
               refresh      1         100        24.2      0.00     27.885     31.975     34.827     62.887      3.00
 effective-permissions      1         100        24.2      0.00      2.538      3.216      3.551     16.533      1.00
        create-company      1         100        24.2      0.00     14.751     18.821     23.783     38.242     15.00
            add-member      1         100        24.2      0.00     14.228     25.384     36.059     43.052     13.00
           assign-role      1         100        24.2      0.00     12.245     20.373     30.876     55.359     12.00
         invite-member      1         100        24.2      0.00     22.645     30.513     33.241     69.617     12.00
     accept-invitation      1         100        24.2      0.00     38.473     46.869     52.204     77.957     19.00
      seat-calculation      1         100        24.2      0.00      1.699      2.318      2.917      5.995      2.00
        revoke-session      1         100        24.2      0.00     38.448     50.494     54.472     68.569      3.00
                 total     12        1200       290.1      0.00     13.839     41.125     50.490     69.617      8.67

medido: 4.14 s
cpu: 2.21 s usuario + 0.40 s sistema = 62.9 % de un nucleo
memoria: RSS 178.8 MB -> 183.1 MB, pico del proceso 183.1 MB
postgres: PostgreSQL 18.6  fsync=on  synchronous_commit=on  (durable por defecto)
criptografia: hasher y tokens baratos (sin scrypt real)
conexiones: 5 abiertas de 7 maximas (5 idle, 0 esperando al terminar)
espera por bloqueos (muestreo cada 50 ms): 83 muestras, 60 con espera, max 1 locks y 2 sesiones esperando
almacenamiento: 28.62 MB sembrados -> 30.69 MB (+2112.0 KB durante la carga)
```

### `full` — 1.000 usuarios, 10 compañías, concurrencia 2, criptografía real

```bash
pnpm --filter identity-bench run full -- --users=1000 --companies=10 --iterations=120 --concurrency=2
```

Cada operación tiene 10 llamadas; `register` y `login` pagan scrypt real (~230-260 ms por llamada):

```
             operacion   peso    llamadas       ops/s      err%        p50        p95        p99       p999      q/op
----------------------  -----  ----------  ----------  --------  ---------  ---------  ---------  ---------  --------
              register      1          10         3.1      0.00    247.364    263.616    263.616    263.616      6.00
                 login      1          10         3.1      0.00    256.581    292.646    292.646    292.646     14.00
      validate-session      1          10         3.1      0.00      4.236      9.004      9.004      9.004      4.00
               refresh      1          10         3.1      0.00      5.972     12.162     12.162     12.162      3.00
 effective-permissions      1          10         3.1      0.00      2.115      3.171      3.171      3.171      1.00
        create-company      1          10         3.1      0.00     14.844     24.519     24.519     24.519     15.00
            add-member      1          10         3.1      0.00     12.995     22.193     22.193     22.193     13.00
           assign-role      1          10         3.1      0.00     11.407     22.056     22.056     22.056     12.00
         invite-member      1          10         3.1      0.00     21.092     36.009     36.009     36.009     12.00
     accept-invitation      1          10         3.1      0.00     26.616     39.233     39.233     39.233     19.00
      seat-calculation      1          10         3.1      0.00      1.638      3.725      3.725      3.725      2.00
        revoke-session      1          10         3.1      0.00     15.678     24.361     24.361     24.361      3.00
                 total     12         120        37.7      0.00     14.560    256.581    263.616    292.646      8.67

medido: 3.18 s
cpu: 4.79 s usuario + 0.50 s sistema = 166.4 % de un nucleo
memoria: RSS 97.6 MB -> 102.7 MB, pico del proceso 166.4 MB
postgres: PostgreSQL 18.6  fsync=on  synchronous_commit=on  (durable por defecto)
criptografia: ScryptPasswordHasher (default N=32768,r=8,p=1, maxConcurrency=4) + CryptoTokenGenerator reales
conexiones: 2 abiertas de 4 maximas (2 idle, 0 esperando al terminar)
espera por bloqueos (muestreo cada 50 ms): 64 muestras, 9 con espera, max 0 locks y 1 sesiones esperando
almacenamiento: 12.08 MB sembrados -> 12.36 MB (+296.0 KB durante la carga)
```

### `crypto` — costo de las operaciones criptográficas

```bash
pnpm --filter identity-bench run crypto
```

```
scrypt parametros: N=32768 r=8 p=1 keyLength=64 maxConcurrency=4  scrypt-iteraciones=5  token-iteraciones=20000

                                 tarea   llamadas         ops/s         p50         p95         p99
--------------------------------------  ---------  ------------  ----------  ----------  ----------
                           scrypt hash          5           4.1     241.264     248.765     248.765
                         scrypt verify          5           4.2     234.402     241.166     241.166
            scrypt verify contra decoy          5           4.3     236.484     237.095     237.095
token issue (CSPRNG 256 bits + sha256)     20.000       93237.4       0.008       0.013       0.024
                   token hash (sha256)     20.000      283055.1       0.002       0.004       0.006

medido: 4.60 s
cpu: 4.27 s usuario + 0.41 s sistema = 101.7 % de un nucleo
memoria: RSS 69.5 MB -> 76.6 MB, pico del proceso 101.6 MB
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
  adaptador y de PostgreSQL: en 1k, ~3.846 ops/s agregadas en memoria contra ~352 ops/s por
  PostgreSQL con 5 conexiones y durabilidad real.
- `refresh` en el seed de 10k midió p50 27,9 ms contra 8,4 ms en 1k en esta máquina; la corrida no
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
