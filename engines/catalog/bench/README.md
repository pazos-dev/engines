# Benchmark de servicios del catálogo

Mide el motor de servicios sobre dos adaptadores con los mismos datos y el mismo driver:

- **`memory`**: repositorios en memoria de `catalog/in-memory`.
- **`postgres`**: `Catalog.open` sobre PostgreSQL real, con un catálogo de prueba
  (`catalog_test_bench_<sufijo>`) que se reinicia con `createSchema()` al arrancar.

No agrega dependencias: son scripts `.mjs` para Node >= 20 que importan el paquete ya compilado
(`dist/`) por rutas relativas.

## Uso

```bash
cd engines/catalog
pnpm build
pnpm bench
```

También se puede correr el entrypoint directo:

```bash
node bench/scripts/run.mjs
node bench/scripts/run.mjs --target memory --rows 50 --iterations 5 --concurrency 4 --duration 1
node bench/scripts/run.mjs --target memory --company alfa
node bench/scripts/run.mjs --help
```

`pnpm bench` usa por defecto ambos targets. Si falta `dist/`, el script lo avisa y pide correr
`pnpm build` en `engines/catalog`.

### Requisito de Postgres

El target `postgres` se conecta a:

```
CATALOG_PG_URL ?? postgresql://postgres:postgres@127.0.0.1:5432/postgres
```

Crea un catálogo de prueba propio con `createSchema()` (borra y recrea sus cinco schemas), así que
necesita permiso para crear schemas en esa base. Cada corrida acota ese catálogo de prueba
`catalog_test_bench_<sufijo>` a la compañía indicada por `--company`. Si Postgres no responde, el
bench lo informa con la URL sin clave, la causa del driver y termina con código 1.

La compañía es el alcance de la instancia del motor, no viaja en cada pedido: cada corrida usa la
compañía indicada (por defecto `bench`) al construir los repositorios en memoria o al abrir el
catálogo Postgres. Los comandos, consultas y el formato de los datos no cambian.

## Flags

| Flag | Qué hace | Defecto |
| --- | --- | --- |
| `--target=memory\|postgres\|both` | adaptadores a medir | `both` |
| `--company` | compañía del catálogo (alcance de la instancia) | `bench` |
| `--rows` | servicios sembrados para la prueba de carga | `500` |
| `--iterations` | repeticiones de idempotencia / escrituras por trabajador en el contador CAS | `50` / `5` |
| `--concurrency` | trabajadores concurrentes | `16` |
| `--duration` | segundos de la prueba de carga | `3` |
| `--seed` | semilla del generador de datos coherentes | `42` |
| `--help` | muestra la ayuda | `false` |

Los flags aceptan `--flag=valor` y `--flag valor`. Los enteros se validan (`rows`, `iterations`,
`concurrency`, `duration` positivos; `seed` cero o más), `--company` tiene que ser texto no vacío y
un flag desconocido termina con error de uso y código 1. `--iterations` fija a la vez las repeticiones de idempotencia y las iteraciones por
trabajador del contador CAS; sin el flag, cada escenario usa su defecto (50 y 5).

## Datos coherentes

`bench/src/dataset.mjs` es el generador compartido (lo reutiliza después la UI local):

- PRNG determinista (`mulberry32`) con `seed`: misma semilla e índice producen el mismo servicio.
- Atributos `a-marca` ("Marca") y `a-modelo` ("Modelo").
- Categorías `cat-dispositivos` ("Dispositivos") con hijas `cat-celulares`, `cat-tablets`,
  `cat-notebooks` (heredan Marca y Modelo), y la rama `cat-repuestos` con hijas `cat-rep-pantallas`,
  `cat-rep-baterias`, `cat-rep-placas` sin atributos propios.
- Artículos de repuesto simples `art-<tipo>-<n>` con sku único, uno por cada categoría de repuesto,
  sembrados con la `Category` ya leída del repositorio.
- Servicios `svc-<n>` coherentes con equipos realistas (Samsung A02/A15, Motorola G8, Xiaomi Redmi
  9, etc.): categoría de celulares/tablets/notebooks o `null` global, tiempo estimado positivo
  (20..120) o `null`, variantes por marca y por marca+modelo sin firmas repetidas (algunas con tiempo
  `null` para heredar), categorías de repuesto y repuestos extra existentes.

Funciones exportadas: `seedBaseCatalog(repos, { articlesCount })` (crea atributos → categorías →
artículos en ese orden, válido para memoria y Postgres), `generateServiceInput(index, options)`,
`makeServiceInputs(count, options)`, `fullServiceInput({ id, name, articleIds })`,
`toService(input)` y helpers de azar (`createRandom`, `randomSearchText`, `randomCategoryId`,
`randomEquipment`).

## Escenarios y asserts

Cada target prepara el catálogo base y corre tres bloques. Un assert fallido se lista y hace que el
runner termine con código 1; los targets se cierran siempre en `try/finally`.

### 1. Idempotencia

- **Alta idempotente**: alta con id explícito `idem-create` (variante sin id informado, tiempo,
  categoría y repuestos) seguida de `--iterations` repeticiones de la misma entrada. Todas devuelven
  el mismo contenido y la revisión queda en 1.
- **Conflicto de contenido**: mismo id con otro nombre; cada intento rechaza con
  `SERVICE_ALREADY_EXISTS` y el guardado queda intacto (revisión 1, nombre original).
- **Update aplicado y reintentado**: `stateOf` rev 1 → update `{ estimatedTimeMin: 30 }` con
  `expectedRevision: 1` → rev 2; `--iterations` repeticiones de la misma llamada devuelven lo
  guardado sin escribir y la revisión sigue en 2.
- **Revisión vencida con contenido distinto**: update con `{ name: "otro" }` y
  `expectedRevision: 1` rechaza con `SERVICE_STALE`, sin tocar nombre, tiempo ni revisión.

Reporta por caso ops, ops/s, duración, p50/p95/p99 y PASS/FAIL.

### 2. Concurrencia

- **Altas simultáneas mismo id, contenido distinto**: `--concurrency` creates concurrentes con
  nombres `worker-i`; exactamente 1 se guarda y los demás rechazan con `SERVICE_ALREADY_EXISTS`.
- **Altas simultáneas mismo id, mismo contenido**: todos devuelven el guardado o rechazan con
  `SERVICE_ALREADY_EXISTS` (la idempotencia cubre reintentos, no llegadas simultáneas); el servicio
  queda guardado una sola vez en revisión 1 y se reporta cuántos devolvieron guardado vs rechazo.
- **Carrera de updates optimistas**: `--concurrency` updates con `expectedRevision: 1`; exactamente
  1 aplica, los demás reciben `SERVICE_STALE`; la revisión final es 2 con el nombre del ganador.
- **Contador CAS con reintentos**: `--concurrency` trabajadores × `--iterations` escrituras cada uno,
  releyendo `stateOf` y reintentando en `SERVICE_STALE` (tope 500) hasta aplicar; la revisión final
  debe ser `1 + workers × iterations`, con cero errores inesperados.

Reporta cada caso PASS/FAIL, duración, ops/s, percentiles y la distribución de resultados.

### 3. Carga

Siembra `--rows` servicios con `repository.insert` directo desde `makeServiceInputs`/`toService`
midiendo tiempo y ops/s. Después, durante `--duration` segundos, `--concurrency` trabajadores
ejecutan una mezcla balanceada y registran latencia por operación:

- `search`: texto aleatorio de un pool con términos que matchean y otros que no, `limit: 20`.
- `offeredTo`: categoría base aleatoria.
- `resolveFor`: servicio aleatorio del pool sembrado + `randomEquipment`.
- `create`: servicio nuevo con id único por trabajador y secuencia.
- `update`: sobre el servicio propio del trabajador, leyendo `stateOf` antes.
- `retryStale`: repite el último update propio con la revisión vieja; debe devolver lo guardado.
- `delete`: borra un servicio creado por el trabajador (si no queda ninguno, crea y borra uno
  descartable).

Reporta la tabla por operación (llamadas, ops/s, errores, p50/p95/p99), el total, la siembra, los
conteos finales coherentes (antes + sembrados + trabajadores, tras limpiar lo creado durante la
carga) y falla si hay cualquier error inesperado.

## Ejemplo real de salida

Corrida con los defaults en esta máquina (`rows=500`, 50 repeticiones de idempotencia, 5
iteraciones CAS por trabajador, concurrencia 16, duración 3 s, seed 42), recortada:

```
catalog bench - target: both  company: bench  seed: 42  rows: 500  iterations: 50 (idem) / 5 (conc)  concurrency: 16  duration: 3 s

=== target: memory ===

idempotencia

caso                                              ops  duracion   ops/s    p50    p95    p99  estado
------------------------------------------------  ---  --------  ------  -----  -----  -----  ------
alta idempotente (mismo contenido)                 50  19.77 ms  2528.8  0.209  1.550  3.065  PASS
alta mismo id, distinto contenido                  50  12.78 ms  3912.1  0.177  0.630  1.272  PASS
update aplicado y reintentado                      50  21.17 ms  2362.0  0.275  1.217  3.919  PASS
update con revision vencida y contenido distinto   50  16.34 ms  3060.6  0.188  1.269  2.603  PASS
...
concurrencia

caso                                            ops  duracion   ops/s    p50    p95    p99  estado
----------------------------------------------  ---  --------  ------  -----  -----  -----  ------
altas simultaneas mismo id, contenido distinto   16  4.813 ms  3324.2  2.001  4.389  4.389  PASS
...
contador CAS con reintentos                      80  71.31 ms  1121.9  0.658  65.13  70.56  PASS

carga

siembra: 500 servicios en 35.25 ms (14184.1 ops/s)
carga: 3.00 s  concurrencia: 16  mezcla: search, offeredTo, resolveFor, create, update, retryStale, delete

operacion   llamadas   ops/s  errores    p50    p95    p99
----------  --------  ------  -------  -----  -----  -----
search          4007  1335.3        0  0.740  1.745  2.270
offeredTo       4010  1336.3        0  1.248  2.370  3.343
resolveFor      4012  1337.0        0  0.657  1.575  2.203
create          4014  1337.7        0  1.726  4.242  5.663
update          4014  1337.7        0  1.595  4.477  6.071
retryStale      4016  1338.3        0  3.832  5.942  8.142
delete          4006  1335.0        0  0.913  2.568  3.312
total         28.079  9357.3        0  1.211  4.455  5.981

conteos: antes=5 sembrados=500 trabajadores=16 limpiados=24 final=521 esperado=521

asserts memory: PASS

=== target: postgres (catalogo catalog_test_bench_kyd2rx) ===
...
carga: 3.09 s  concurrencia: 16  mezcla: search, offeredTo, resolveFor, create, update, retryStale, delete

operacion   llamadas  ops/s  errores    p50    p95    p99
----------  --------  -----  -------  -----  -----  -----
search            59   19.1        0  45.19  202.2  234.1
offeredTo         62   20.1        0  70.64  234.3  375.8
resolveFor        62   20.1        0  25.54  68.39  143.7
create            64   20.7        0  115.6  304.3  527.3
update            62   20.1        0  178.0  295.2  379.8
retryStale        61   19.7        0  202.8  421.4  558.0
delete            59   19.1        0  52.81  159.7  179.5
total            429  138.9        0  86.25  263.3  421.4

conteos: antes=5 sembrados=500 trabajadores=16 limpiados=21 final=521 esperado=521

asserts postgres: PASS

resultado: PASS
```

Los números del target `postgres` dependen de la máquina y del clúster; el bench mide el camino
completo del motor (comandos, consultas y adaptador), no el SQL aislado.
